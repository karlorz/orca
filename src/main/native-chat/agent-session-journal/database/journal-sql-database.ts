import { JournalSqlForkCopy } from '../forks/journal-sql-fork-copy'
import type { JournalForkPreparationInput } from '../forks/journal-fork-preparation'
import { randomUUID } from 'node:crypto'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { LoadedAgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import { JournalSqlOwner } from '../journal-sql-owner'
import { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { JournalSqlConversions } from '../conversion/journal-sql-conversions'
import { JournalSqlActivity, JournalSqlSendingChats } from '../maintenance/journal-sql-activity'
import { createJournalSqlMaintenance } from '../maintenance/journal-sql-maintenance-owner'
import type { JournalSqlBackgroundMaintenance } from '../maintenance/journal-sql-background-maintenance'
import type { JournalOpenRecovery, JournalWriterCommand } from '../writing/journal-writer-command'
import type { JournalWriterCommit } from '../writing/journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from '../journal-writer-effects'
import type { CommandReceiptScope } from '../writing/command-receipt-schema'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import { assertJournalChatReadable } from '../replay/journal-open-failure'
import { journalDatabasePath, journalDomainDatabasePath } from './journal-host-database'
import { agentSessionTabTableFromStored } from '../../../runtime/agent-session/records/agent-session-tab-table'
import type { JournalSqlStoredRecords } from '../chat-reads/journal-sql-database-read'

type InstalledRecords = LoadedAgentSessionStoreState &
  Pick<JournalSqlStoredRecords, 'deletedChats' | 'hasSavedChats'>

/** The runtime owns workers, never a writable connection or a retained chat projection. */
type JournalSqlDatabaseOptions = {
  readerPath?: string
  onMaintenanceError: (error: unknown, sessionId?: string) => void
  /** Each periodic maintenance pass, for owners that recover their own work on it. */
  onMaintenanceTick?: () => void
}

/** Maximum valid open guards per process-local session lane entry; extra guards start valid=false. */
export const JOURNAL_SQL_MAX_LIVE_SESSION_GUARDS = 16
/**
 * Maximum simultaneously tracked session lane entries on one JournalSqlDatabase instance.
 * Idle entries (zero open guards, zero pending/active tickets) are removed from the map. When the map
 * is full for a new session, serialize runs the callback on the normal per-session FIFO chain without
 * lane ticket bookkeeping, invalidates guards for that session only if admission was passed, and never
 * rejects or alters the callback result on account of guard storage.
 */
export const JOURNAL_SQL_MAX_TRACKED_SESSION_LANES = 4096

/**
 * Process-local opaque guard handle for one JournalSqlDatabase instance. Guard state is bound to this
 * instance, one sessionId and one handle ownerToken. Provides no cross-process exclusion and no
 * atomicity with provider transport writes.
 */
export class JournalSqlLaneGuard {
  constructor(readonly sessionId: string) {}
}

/** Attributed lane admission for this process-local database instance only. */
export type JournalSqlLaneAdmission = {
  readonly guard: JournalSqlLaneGuard
  readonly ownerToken: string
  readonly kind: 'write' | 'barrier'
}

/** Journal physical and public cursors compared by runSessionLaneBarrier before admitSync. */
export type JournalSqlLaneCut = {
  readonly physicalEpoch: string
  readonly physicalSequence: number
  readonly publicEpoch: string
  readonly publicSequence: number
}

/** Instantaneous process-local lane counters; numeric values alone are never a cross-call proof. */
export type JournalSqlSessionLaneState = Readonly<{
  nextTicket: number
  completedTicket: number
  activeTicket: number
  pending: number
  liveGuards: number
  effectsInFlight: number
  effectsGeneration: number
  authorityGeneration: number
  closed: boolean
}>

/** Process-local guard state snapshot; null after closeSessionLaneGuard removes the WeakMap entry. */
export type JournalSqlLaneGuardSnapshot = Readonly<{
  sessionId: string
  valid: boolean
  closed: boolean
  reason: string | null
  barrierTicket: number
  ownWriteAdmissions: number
}>

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

type SessionLaneEntry = {
  /** Non-reusable object identity assigned once per entry lifetime; never copied or reset. */
  readonly identity: object
  readonly sessionId: string
  nextTicket: number
  completedTicket: number
  activeTicket: number
  pending: number
  ticketsExhausted: boolean
  /** Holds ONLY valid, open guards (capped at JOURNAL_SQL_MAX_LIVE_SESSION_GUARDS). */
  guards: Set<SessionGuardState>
}

type SessionGuardState = {
  guard: JournalSqlLaneGuard
  sessionId: string
  ownerToken: string
  /** Exact SessionLaneEntry object instance this guard belongs to (null if map capacity refused). */
  entry: SessionLaneEntry | null
  entryIdentity: object | null
  /** First lane ticket number to be admitted AFTER guard creation (entry.nextTicket at start). */
  startNextTicket: number
  effectsGeneration: number
  authorityGeneration: number
  valid: boolean
  closed: boolean
  reason: string | null
  barrierTicket: number
  ownWriteAdmissions: number
}

export class JournalSqlDatabase {
  readonly readers: JournalSqlReaderPool
  readonly conversions: JournalSqlConversions
  private readonly activity = new JournalSqlActivity()
  isSessionActive = (sessionId: string): boolean => this.activity.isSessionActive(sessionId)
  private readonly maintenance: JournalSqlBackgroundMaintenance
  private readonly sessions = new Map<string, Promise<unknown>>()
  // Reclaimed when idle; guard state also holds this exact entry reference (entry ABA check).
  private readonly sessionLaneEntries = new Map<string, SessionLaneEntry>()
  private readonly laneGuardStates = new WeakMap<JournalSqlLaneGuard, SessionGuardState>()
  private effectsInFlight = 0
  private effectsGeneration = 1
  private authorityGeneration = 1
  readonly sending = new JournalSqlSendingChats((sessionId) => this.writer.promote(sessionId))
  private closing: Promise<void> | undefined
  private closed = false

  private constructor(
    private readonly writer: JournalSqlOwner,
    readonly stateDirectory: string,
    readonly readOnly: boolean,
    options: JournalSqlDatabaseOptions
  ) {
    this.readers = new JournalSqlReaderPool(
      journalDomainDatabasePath(stateDirectory),
      journalDatabasePath(stateDirectory),
      options.readerPath,
      (cache) => {
        if (!this.readOnly && !this.closed && !this.activity.isSessionActive(cache.sessionId)) {
          void this.writer.maintain({ kind: 'outline-cache', cache }).catch((error: unknown) => {
            if (!this.closed) {
              options.onMaintenanceError(error, cache.sessionId)
            }
          })
        }
      },
      () => assertJournalChatReadable(this.readOnly),
      (sessionId, signal) => this.maintenance.completePromptEligibility(sessionId, signal)
    )
    this.conversions = new JournalSqlConversions(writer, this.readers, this.activity.waitForIdle)
    this.maintenance = createJournalSqlMaintenance(
      writer,
      this.readers,
      this.conversions,
      this.activity,
      options,
      this.readOnly ? null : stateDirectory
    )
    writer.isBusy = () => this.activity.active || this.sending.active || this.maintenance.active
  }

  static async open(
    stateDirectory: string,
    options: JournalSqlDatabaseOptions & { writerPath?: string }
  ): Promise<JournalSqlDatabase> {
    const filename = journalDomainDatabasePath(stateDirectory)
    const writer = await JournalSqlOwner.start(filename, stateDirectory, options.writerPath)
    try {
      return new JournalSqlDatabase(writer, stateDirectory, await writer.opened(), options)
    } catch (error) {
      await writer.close()
      throw error
    }
  }

  get isClosed(): boolean {
    return this.closed
  }

  set onFault(listener: (error: Error) => void) {
    this.writer.onFault = listener
  }

  /** An invalid acknowledged result cannot become a stale base for another write. */
  fault = (error: Error): void => {
    this.bumpAuthorityGeneration('journal_fault')
    this.writer.fault(error)
  }

  /** The installed record-store slot owns maintenance, including before chat-host construction. */
  startMaintenance(): Promise<void> {
    return this.readOnly || this.closed ? Promise.resolve() : this.maintenance.start()
  }

  stopMaintenance = (): void => this.maintenance.stop()

  holdActivity = (): (() => void) => this.activity.hold()

  setSessionActive(sessionId: string, active: boolean): void {
    this.activity.setSessionActive(sessionId, active)
  }

  requestSweep(): void {
    if (!this.readOnly && !this.closed) {
      void this.maintenance.requestSweep()
    }
  }

  /** Source attachment custody starts before the WAL snapshot and ends with disposable preparation. */
  async prepareForkCopy(
    input: JournalForkPreparationInput,
    signal?: AbortSignal
  ): Promise<JournalSqlForkCopy> {
    this.assertOpen()
    this.bumpAuthorityGeneration('fork_source_hold')
    const held = await this.writer.maintain({
      kind: 'fork-source-hold',
      sessionId: input.source.sessionId
    })
    if (!held || typeof held !== 'object' || !('token' in held)) {
      throw new Error('fork source has no attachment custody')
    }
    return JournalSqlForkCopy.capture(
      this.readers,
      input,
      async () => {
        await this.writer.maintain({ kind: 'fork-source-release', token: held.token })
        this.requestSweep()
      },
      () => this.requestSweep(),
      signal
    )
  }

  loadRecords = (): Promise<LoadedAgentSessionStoreState> => this.observeRecords(this.readOnly)

  /** One installation transaction owns both invalidation and the rows exposed to this host. */
  async installRecords(): Promise<InstalledRecords> {
    this.assertOpen()
    this.bumpAuthorityGeneration('install_records')
    if (this.readOnly) {
      return this.observeRecords(true)
    }
    try {
      return this.restoreRecordTabs(await this.writer.installRecords())
    } catch {
      // Saved chats remain readable; the writer retries installation before admitting any mutation.
      return this.observeRecords(true)
    }
  }

  private async observeRecords(unreconciled: boolean): Promise<LoadedAgentSessionStoreState> {
    this.assertOpen()
    const result = await this.readers.database({
      kind: 'records',
      ...(unreconciled ? { unreconciled: true } : {})
    })
    if (result.kind !== 'records') {
      throw new Error('journal reader returned no records')
    }
    return this.restoreRecordTabs(result.records)
  }

  private restoreRecordTabs({
    backgroundSessions,
    sessionTabs,
    ...records
  }: JournalSqlStoredRecords): InstalledRecords {
    return {
      ...records,
      sessionTabs: sessionTabs && agentSessionTabTableFromStored(sessionTabs, backgroundSessions)
    }
  }

  async readCommandReceipt(
    scope: CommandReceiptScope,
    operationId: string,
    options?: { signal?: AbortSignal }
  ) {
    this.assertOpen()
    const result = await this.readers.database({ kind: 'receipt', scope, operationId }, options)
    if (result.kind !== 'receipt') {
      throw new Error('journal reader returned no receipt')
    }
    return result.receipt
  }

  async sessionEpoch(
    sessionId: string,
    options?: { signal?: AbortSignal }
  ): Promise<string | null> {
    this.assertOpen()
    const result = await this.readers.database({ kind: 'epoch', sessionId }, options)
    if (result.kind !== 'epoch') {
      throw new Error('journal reader returned no epoch')
    }
    return result.epoch
  }

  /** In the chat's lane: a fork install moves the physical epoch that later opens must target. */
  rememberSessionEpoch(sessionId: string, epoch: string): void {
    this.conversions.rememberReady(sessionId, epoch)
  }

  ensureSessionEpoch(sessionId: string): Promise<string | null> {
    return this.readOnly
      ? Promise.resolve(null)
      : this.serialize(sessionId, () => this.conversions.ensure(sessionId))
  }

  openSession(
    { sessionId, workspaceId, agent }: AgentSessionJournalIdentity,
    savedAt = Date.now(),
    recover?: JournalOpenRecovery,
    signal?: AbortSignal
  ) {
    signal?.throwIfAborted()
    return this.serialize(sessionId, async () => {
      signal?.throwIfAborted()
      assertJournalChatReadable(this.readOnly)
      let epoch = await this.conversions.ensure(sessionId)
      if (epoch === null) {
        signal?.throwIfAborted()
        const founded = await this.writer.maintain({
          kind: 'import-finish',
          header: {
            sessionId,
            workspaceId,
            epoch: randomUUID(),
            head: {
              lastSequence: 0,
              highestFence: 0,
              contextBoundary: 0,
              lastActivityAt: 0,
              derivedTurnItemId: null,
              historyOrigin: null,
              queueFailureBoundary: 0,
              queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
            }
          }
        })
        if (typeof founded !== 'string') {
          throw new Error('founded journal has no physical epoch')
        }
        epoch = founded
        this.conversions.rememberReady(sessionId, epoch)
      }
      signal?.throwIfAborted()
      const target = { sessionId, epoch, ownerToken: randomUUID() }
      try {
        const operation = { kind: 'open' as const, recover, agent }
        return { target, commit: await this.writer.write({ target, operation, savedAt }) }
      } catch (error) {
        if (!this.writer.recordsPending) {
          throw error
        }
      }
      const head = await this.readers.point({ sessionId, operation: { kind: 'metadata' } })
      if (head.kind !== 'metadata') {
        throw new Error('journal reader returned no opening head')
      }
      const { cursor, queueRevision, queueWaitingCount, physicalCursor: value } = head
      const empty = { inputChanged: false, items: [], keys: [], inputKeys: [], effects: [] }
      return { target, commit: { cursor, queueRevision, queueWaitingCount, value, ...empty } }
    })
  }

  /** In the chat's lane after any conversion. Its epoch stays remembered as ready, so a conversion
   *  page listed before the deletion returns it instead of importing the original again. */
  forgetChat(sessionId: string, forget: () => Promise<boolean>): Promise<boolean> {
    return this.serialize(sessionId, () => this.conversions.ensure(sessionId).then(forget))
  }

  write(command: JournalWriterCommand): Promise<JournalWriterCommit> {
    return this.serialize(command.target.sessionId, () => this.writer.write(command))
  }

  effects(effects: readonly JournalWriterEffect[]): Promise<JournalWriterEffectResult[]> {
    this.assertOpen()
    // Direct effects bypass serialize on this instance: invalidate live guards and bump effectsGeneration.
    // Effects inside a serialize callback run on the writer of that ticket instead.
    this.effectsInFlight += 1
    this.bumpEffectsGeneration()
    this.invalidateAllLaneGuards('direct_effects')
    const release = this.activity.hold()
    return this.writer.effects(effects).finally(() => {
      this.effectsInFlight -= 1
      this.bumpEffectsGeneration()
      release()
    })
  }

  /** Planning and ordered reads share the chat's lane; ordinary readers see the last COMMIT. */
  serialize<T>(
    sessionId: string,
    run: (writer: Pick<JournalSqlOwner, 'write' | 'effects' | 'maintain'>) => T | Promise<T>,
    admission?: JournalSqlLaneAdmission
  ): Promise<T> {
    this.assertOpen()
    const entry = this.laneEntryForAdmission(sessionId)
    if (!entry) {
      if (admission) {
        this.invalidateLaneGuardsForSession(sessionId, 'untracked_lane_admission')
      }
      return this.serializeOnLaneChain(sessionId, run)
    }
    const ticket = entry.nextTicket
    if (entry.nextTicket < Number.MAX_SAFE_INTEGER) {
      entry.nextTicket += 1
    } else {
      entry.ticketsExhausted = true
      this.bumpAuthorityGeneration('lane_ticket_overflow')
    }
    let matchedState: SessionGuardState | undefined
    if (admission) {
      const state = this.laneGuardStates.get(admission.guard)
      if (
        state &&
        !state.closed &&
        state.valid &&
        state.sessionId === sessionId &&
        state.ownerToken === admission.ownerToken &&
        state.entry === entry &&
        state.entryIdentity === entry.identity &&
        entry.guards.has(state) &&
        !entry.ticketsExhausted
      ) {
        if (admission.kind === 'write') {
          matchedState = state
          state.ownWriteAdmissions += 1
        } else if (admission.kind === 'barrier' && state.barrierTicket === 0) {
          matchedState = state
          state.barrierTicket = ticket
        }
      }
    }
    // Only the matched guard stays valid on this ticket; all other live guards on this entry are invalidated.
    for (const other of [...entry.guards]) {
      if (other !== matchedState) {
        if (other.valid && !other.closed) {
          other.valid = false
          other.reason ??= matchedState ? 'competing_guard_admission' : 'unclassified_admission'
        }
        if (!other.valid || other.closed) {
          entry.guards.delete(other)
        }
      }
    }
    entry.pending += 1
    const release = this.activity.hold()
    const result = (this.sessions.get(sessionId) ?? Promise.resolve()).then(() => {
      entry.activeTicket = ticket
      return run(this.writer)
    })
    // completeLaneTicket runs on accounted before the chained settled promise releases the next ticket.
    const accounted = result.then(
      (value) => {
        this.completeLaneTicket(entry, ticket)
        return value
      },
      (error: unknown) => {
        this.completeLaneTicket(entry, ticket)
        throw error
      }
    )
    const settled = accounted
      .catch(() => {})
      .finally(() => {
        release()
        if (this.sessions.get(sessionId) === settled) {
          this.sessions.delete(sessionId)
        }
      })
    this.sessions.set(sessionId, settled)
    return accounted
  }

  private serializeOnLaneChain<T>(
    sessionId: string,
    run: (writer: Pick<JournalSqlOwner, 'write' | 'effects' | 'maintain'>) => T | Promise<T>
  ): Promise<T> {
    const release = this.activity.hold()
    const result = (this.sessions.get(sessionId) ?? Promise.resolve()).then(() => run(this.writer))
    const settled = result
      .catch(() => {})
      .finally(() => {
        release()
        if (this.sessions.get(sessionId) === settled) {
          this.sessions.delete(sessionId)
        }
      })
    this.sessions.set(sessionId, settled)
    return result
  }

  laneAdmissionState(sessionId: string): JournalSqlSessionLaneState {
    const entry = this.sessionLaneEntries.get(sessionId)
    return Object.freeze({
      nextTicket: entry?.nextTicket ?? 1,
      completedTicket: entry?.completedTicket ?? 0,
      activeTicket: entry?.activeTicket ?? 0,
      pending: entry?.pending ?? 0,
      liveGuards: entry?.guards.size ?? 0,
      effectsInFlight: this.effectsInFlight,
      effectsGeneration: this.effectsGeneration,
      authorityGeneration: this.authorityGeneration,
      closed: this.closed
    })
  }

  beginSessionLaneGuard(sessionId: string, ownerToken: string): JournalSqlLaneGuard {
    this.assertOpen()
    const entry = this.laneEntryForAdmission(sessionId)
    const guard = new JournalSqlLaneGuard(sessionId)
    const hasCapacity = entry !== null && entry.guards.size < JOURNAL_SQL_MAX_LIVE_SESSION_GUARDS
    const state: SessionGuardState = {
      guard,
      sessionId,
      ownerToken,
      entry: entry ?? null,
      entryIdentity: entry?.identity ?? null,
      startNextTicket: entry?.nextTicket ?? 1,
      effectsGeneration: this.effectsGeneration,
      authorityGeneration: this.authorityGeneration,
      valid: hasCapacity,
      closed: false,
      reason: hasCapacity
        ? null
        : entry === null
          ? 'lane_map_capacity'
          : 'guard_capacity',
      barrierTicket: 0,
      ownWriteAdmissions: 0
    }
    if (state.valid && entry) {
      entry.guards.add(state)
    }
    this.laneGuardStates.set(guard, state)
    return guard
  }

  sessionLaneGuardSnapshot(guard: JournalSqlLaneGuard): JournalSqlLaneGuardSnapshot | null {
    const state = this.laneGuardStates.get(guard)
    if (!state) {
      return null
    }
    return Object.freeze({
      sessionId: state.sessionId,
      valid: state.valid,
      closed: state.closed,
      reason: state.reason,
      barrierTicket: state.barrierTicket,
      ownWriteAdmissions: state.ownWriteAdmissions
    })
  }

  /** Marks one guard invalid on this instance until close removes its WeakMap entry. */
  invalidateSessionLaneGuard(guard: JournalSqlLaneGuard, reason: string): void {
    const state = this.laneGuardStates.get(guard)
    if (!state || state.closed) {
      return
    }
    state.valid = false
    state.reason ??= reason
    state.entry?.guards.delete(state)
    if (state.entry) {
      this.maybeReclaimLaneEntry(state.sessionId, state.entry)
    }
  }

  /** Idempotent close: removes this guard from entry.guards and WeakMap without reviving other guards. */
  closeSessionLaneGuard(guard: JournalSqlLaneGuard): void {
    const state = this.laneGuardStates.get(guard)
    if (!state) {
      return
    }
    state.closed = true
    state.valid = false
    state.entry?.guards.delete(state)
    this.laneGuardStates.delete(guard)
    if (state.entry) {
      this.maybeReclaimLaneEntry(state.sessionId, state.entry)
    }
  }

  /**
   * Final barrier ticket on this instance's in-process session lane. Resolves null before admitSync when
   * the database/guard is closed or invalid, readCut rejects, lane/effects/authority preconditions fail or
   * cut differs from expectedCut. readCut must only read journal cursors (no nested lane admission and no
   * provider response wait). admitSync must return synchronously: on a thenable return the barrier attaches
   * a rejection observer immediately without awaiting the thenable or holding the lane ticket for it,
   * invalidates the guard and rejects with its contract Error. Side effects already started by such an
   * admitSync are neither awaited nor undone. Never proves cross-process mutual exclusion or transport
   * atomicity.
   */
  runSessionLaneBarrier<T>(
    guard: JournalSqlLaneGuard,
    ownerToken: string,
    expectedCut: JournalSqlLaneCut,
    readCut: () => Promise<JournalSqlLaneCut>,
    admitSync: (cut: JournalSqlLaneCut) => T
  ): Promise<T | null> {
    if (this.closed) {
      return Promise.resolve(null)
    }
    const state = this.laneGuardStates.get(guard)
    if (!state || state.closed || !state.valid || state.entry === null) {
      return Promise.resolve(null)
    }
    const sessionId = guard.sessionId
    const entry = state.entry
    return this.serialize(
      sessionId,
      async (): Promise<T | null> => {
        if (!this.laneBarrierReady(sessionId, entry, state, ownerToken)) {
          return null
        }
        let cut: JournalSqlLaneCut
        try {
          cut = await readCut()
        } catch {
          return null
        }
        if (!this.laneBarrierReady(sessionId, entry, state, ownerToken)) {
          return null
        }
        if (
          cut.physicalEpoch !== expectedCut.physicalEpoch ||
          cut.physicalSequence !== expectedCut.physicalSequence ||
          cut.publicEpoch !== expectedCut.publicEpoch ||
          cut.publicSequence !== expectedCut.publicSequence
        ) {
          return null
        }
        const admitted = admitSync(cut)
        if (isPromiseLike(admitted)) {
          // Observe rejection now so the forbidden thenable never triggers an unhandled rejection; never await it.
          void Promise.resolve(admitted).then(() => undefined, () => undefined)
          this.invalidateSessionLaneGuard(guard, 'async_admit_sync_returned')
          throw new Error('journal lane barrier admitSync must return synchronously')
        }
        return admitted
      },
      { guard, ownerToken, kind: 'barrier' }
    )
  }

  private laneBarrierReady(
    sessionId: string,
    entry: SessionLaneEntry,
    state: SessionGuardState | undefined,
    ownerToken: string
  ): state is SessionGuardState {
    return Boolean(
      state &&
        !state.closed &&
        state.valid &&
        !this.closed &&
        state.sessionId === sessionId &&
        state.ownerToken === ownerToken &&
        state.entry === entry &&
        state.entryIdentity === entry.identity &&
        this.sessionLaneEntries.get(sessionId) === entry &&
        entry.guards.has(state) &&
        state.barrierTicket > 0 &&
        entry.activeTicket === state.barrierTicket &&
        !entry.ticketsExhausted &&
        // Prior lane tickets completed and only this barrier ticket remains pending on this entry.
        entry.completedTicket >= state.startNextTicket - 1 &&
        entry.completedTicket === state.barrierTicket - 1 &&
        entry.pending === 1 &&
        this.effectsInFlight === 0 &&
        this.effectsGeneration === state.effectsGeneration &&
        this.authorityGeneration === state.authorityGeneration
    )
  }

  private laneEntryForAdmission(sessionId: string): SessionLaneEntry | null {
    const existing = this.sessionLaneEntries.get(sessionId)
    if (existing) {
      return existing
    }
    if (this.sessionLaneEntries.size >= JOURNAL_SQL_MAX_TRACKED_SESSION_LANES) {
      return null
    }
    const entry: SessionLaneEntry = {
      identity: Object.freeze({}),
      sessionId,
      nextTicket: 1,
      completedTicket: 0,
      activeTicket: 0,
      pending: 0,
      ticketsExhausted: false,
      guards: new Set()
    }
    this.sessionLaneEntries.set(sessionId, entry)
    return entry
  }

  private maybeReclaimLaneEntry(sessionId: string, entry: SessionLaneEntry): void {
    if (
      entry.guards.size === 0 &&
      entry.pending === 0 &&
      entry.activeTicket === 0 &&
      this.sessionLaneEntries.get(sessionId) === entry
    ) {
      this.sessionLaneEntries.delete(sessionId)
    }
  }

  private completeLaneTicket(entry: SessionLaneEntry, ticket: number): void {
    entry.pending -= 1
    if (entry.activeTicket === ticket) {
      entry.activeTicket = 0
    }
    if (!entry.ticketsExhausted && ticket === entry.completedTicket + 1) {
      entry.completedTicket = ticket
    } else if (!entry.ticketsExhausted) {
      entry.ticketsExhausted = true
      this.bumpAuthorityGeneration('lane_ticket_order')
    }
    this.maybeReclaimLaneEntry(entry.sessionId, entry)
  }

  private invalidateLaneGuardsForSession(sessionId: string, reason: string): void {
    const entry = this.sessionLaneEntries.get(sessionId)
    if (!entry) {
      return
    }
    for (const state of [...entry.guards]) {
      if (!state.closed && state.valid) {
        state.valid = false
        state.reason ??= reason
      }
      if (!state.valid || state.closed) {
        entry.guards.delete(state)
      }
    }
    this.maybeReclaimLaneEntry(sessionId, entry)
  }

  private invalidateAllLaneGuards(reason: string): void {
    for (const entry of [...this.sessionLaneEntries.values()]) {
      for (const state of [...entry.guards]) {
        if (!state.closed && state.valid) {
          state.valid = false
          state.reason ??= reason
        }
        if (!state.valid || state.closed) {
          entry.guards.delete(state)
        }
      }
      this.maybeReclaimLaneEntry(entry.sessionId, entry)
    }
  }

  private bumpEffectsGeneration(): void {
    if (this.effectsGeneration < Number.MAX_SAFE_INTEGER) {
      this.effectsGeneration += 1
    } else {
      this.effectsGeneration = 1
      this.bumpAuthorityGeneration('effects_generation_wrap')
    }
  }

  private bumpAuthorityGeneration(reason: string): void {
    this.authorityGeneration =
      this.authorityGeneration < Number.MAX_SAFE_INTEGER ? this.authorityGeneration + 1 : 1
    this.invalidateAllLaneGuards(reason)
  }

  onSessionCommit: JournalSqlOwner['onSessionCommit'] = (listener) =>
    this.writer.onSessionCommit(listener)

  close(): Promise<void> {
    this.bumpAuthorityGeneration('database_close')
    this.closing ??= this.finishClose().catch((error: unknown) => {
      this.closing = undefined
      throw error
    })
    return this.closing
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new AgentSessionJournalError('journal_closed', 'the chat journal database is closed')
    }
  }

  private async finishClose(): Promise<void> {
    this.closed = true
    this.maintenance.stop()
    await Promise.allSettled(this.sessions.values())
    await this.conversions.close()
    await this.maintenance.settled()
    await this.readers.close()
    await this.writer.close()
  }
}
