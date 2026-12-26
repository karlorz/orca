import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  isFinalAutomationRunStatus,
  type AutomationRunChatAutoClose,
  type AutomationRunTerminalAutoClose,
  type ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import {
  WORKER_AUTO_CLOSE_GRACE_MS,
  type WorkerAutoCloseState
} from '../../shared/orchestration/workers/worker-auto-close'
import { automationChatAutoCloseState } from './automation-chat-auto-close-state'
import { closeAutomationChat } from './close-automation-chat'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { watchAutomationChatWork } from './watch-automation-chat-work'
import { isBotSessionThreadLinked } from '../bots/bot-chat-replacement'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { keepRefusedByAutomationRunTerminalClosing } from './terminal-retirement/automation-run-terminal-closing'
import type { AutomationRunTerminalIdentity } from './terminal-retirement/automation-run-terminal-observation'
import type {
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './terminal-retirement/close-automation-run-terminal'

const CLOSE_RETRY_MS = 15_000
const PERSIST_ATTEMPTS = 3

export type AutomationChatAutoCloseStore = Pick<
  Store,
  | 'listAutomationRuns'
  | 'updateAutomationRunChatAutoClose'
  | 'updateAutomationRunTerminalAutoClose'
  | 'flushPendingOrThrowAsync'
>

export type AutomationChatAutoCloseHost = {
  now: () => number
  persist: () => Promise<void>
  isThreadLinked: (sessionId: string) => boolean
  publishedWork: (
    sessionId: string
  ) => { working: boolean; actionablePrompts: readonly unknown[] } | null
  closeChat: typeof closeAutomationChat
  watchWork?: (observe: (sessionId: string) => void) => () => void
  observeRunTerminal?: (
    expected: AutomationRunTerminalIdentity
  ) => { work: { state: 'idle' | 'busy' | 'unknown' } } | null
  closeRunTerminal?: (
    input: Omit<CloseAutomationRunTerminalInput, 'persistHistory'>
  ) => Promise<CloseAutomationRunTerminalResult>
}

type RuntimeTerminalAutoClose = {
  observeAutomationRunTerminal?: AutomationChatAutoCloseHost['observeRunTerminal']
  closeAutomationRunTerminal?: AutomationChatAutoCloseHost['closeRunTerminal']
}

function defaultHost(
  runtime: OrcaRuntimeService,
  store: AutomationChatAutoCloseStore
): AutomationChatAutoCloseHost {
  const terminal = runtime as OrcaRuntimeService & RuntimeTerminalAutoClose
  return {
    now: () => Date.now(),
    persist: () => store.flushPendingOrThrowAsync({ drainToStableGeneration: false }),
    isThreadLinked: (sessionId) => isBotSessionThreadLinked(runtime, sessionId),
    publishedWork: (sessionId) => getStructuredAgentSessionHost()?.publishedWork(sessionId) ?? null,
    closeChat: closeAutomationChat,
    watchWork: watchAutomationChatWork,
    observeRunTerminal: (expected) => terminal.observeAutomationRunTerminal?.(expected) ?? null,
    closeRunTerminal: (input) =>
      terminal.closeAutomationRunTerminal
        ? terminal.closeAutomationRunTerminal(input)
        : Promise.resolve({ closed: false, reason: 'runtime-unarmed' })
  }
}

function terminalTimerKey(paneKey: string): string {
  return `terminal:${paneKey}`
}

export class AutomationChatAutoClose {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly closing = new Set<string>()
  private readonly persistFailed = new Set<string>()
  private persistChain: Promise<boolean> = Promise.resolve(true)
  private readonly runsBySession = new Map<string, { runId: string; automationId: string }>()
  private stopWork: (() => void) | null = null
  private stopped = false
  private generation = 0
  private readonly host: AutomationChatAutoCloseHost

  constructor(
    private readonly store: AutomationChatAutoCloseStore,
    private readonly runtime: OrcaRuntimeService,
    host?: Partial<AutomationChatAutoCloseHost>
  ) {
    this.host = { ...defaultHost(runtime, store), ...host }
  }

  start(): void {
    this.stopped = false
    this.generation += 1
    this.runsBySession.clear()
    for (const run of this.store.listAutomationRuns()) {
      if (run.chatAutoClose) {
        this.runsBySession.set(run.chatAutoClose.sessionId, {
          runId: run.id,
          automationId: run.automationId
        })
      }
    }
    this.stopWork?.()
    this.stopWork = (this.host.watchWork ?? watchAutomationChatWork)((sessionId) =>
      this.observeWork(sessionId)
    )
    void this.sweep()
  }

  stop(): void {
    this.stopped = true
    this.generation += 1
    this.stopWork?.()
    this.stopWork = null
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.closing.clear()
    this.runsBySession.clear()
  }

  async track(sessionId: string, runId: string): Promise<void> {
    const run = this.runById(runId)
    if (
      run?.sessionKind !== 'chat' ||
      (run.chatSessionId !== null && run.chatSessionId !== sessionId) ||
      (run.chatAutoClose && run.chatAutoClose.sessionId !== sessionId) ||
      this.host.isThreadLinked(sessionId)
    ) {
      return
    }
    if (run.chatAutoClose) {
      this.runsBySession.set(sessionId, { runId, automationId: run.automationId })
      this.finish(runId)
      return
    }
    const updated = this.write(runId, sessionId, {
      sessionId,
      workspaceId: run.workspaceId,
      closesAt: null,
      kept: false,
      graceStartedAt: null,
      activityGeneration: 0
    })
    if (updated) {
      this.runsBySession.set(sessionId, { runId, automationId: updated.automationId })
      this.schedule(updated)
      if (!(await this.enqueuePersist(sessionId))) {
        this.persistFailed.add(sessionId)
      }
      this.finish(runId)
    }
  }

  async trackTerminal(
    runId: string,
    receipt: {
      paneKey: string
      ptyId: string
      incarnationId: string | null
    }
  ): Promise<void> {
    const run = this.runById(runId)
    if (!run || run.sessionKind !== 'terminal' || run.terminalAutoClose) {
      if (run?.terminalAutoClose) {
        this.finish(runId)
      }
      return
    }
    if (run.terminalPaneKey && run.terminalPaneKey !== receipt.paneKey) {
      return
    }
    const updated = this.writeTerminal(runId, {
      paneKey: receipt.paneKey,
      ptyId: receipt.ptyId,
      incarnationId: receipt.incarnationId,
      workspaceId: run.workspaceId,
      closesAt: null,
      kept: false,
      activityGeneration: 0
    })
    if (updated) {
      this.schedule(updated)
      if (!(await this.enqueuePersist(receipt.paneKey))) {
        this.persistFailed.add(receipt.paneKey)
      }
      this.finish(runId)
    }
  }

  read(sessionId: string): WorkerAutoCloseState | null {
    const lifecycle = this.runForSession(sessionId)?.chatAutoClose
    if (!lifecycle) {
      return null
    }
    const state = automationChatAutoCloseState(lifecycle)
    if (lifecycle.kept && this.persistFailed.has(sessionId)) {
      return { kept: true, automation: true, saved: false }
    }
    return state
  }

  readTerminal(paneKey: string): WorkerAutoCloseState | null {
    const lifecycle = this.runForPane(paneKey)?.terminalAutoClose
    if (!lifecycle) {
      return null
    }
    const state = automationChatAutoCloseState({
      sessionId: paneKey,
      workspaceId: lifecycle.workspaceId,
      closesAt: lifecycle.closesAt,
      kept: lifecycle.kept,
      graceStartedAt: null,
      activityGeneration: lifecycle.activityGeneration
    })
    if (lifecycle.kept && this.persistFailed.has(paneKey)) {
      return { kept: true, automation: true, saved: false }
    }
    return state
  }

  async setTerminalKeptOpen(runId: string, keep: boolean): Promise<boolean> {
    const run = this.runById(runId)
    const lifecycle = run?.terminalAutoClose
    if (!run || !lifecycle || !lifecycle.incarnationId) {
      return false
    }
    if (keepRefusedByAutomationRunTerminalClosing(lifecycle.ptyId, lifecycle.incarnationId)) {
      throw new OrchestrationError(
        'runtime_unavailable',
        'Keep open is unavailable while the terminal is closing.'
      )
    }
    const updated = this.writeTerminal(runId, {
      ...lifecycle,
      kept: keep,
      closesAt: keep ? null : lifecycle.closesAt
    })
    if (updated) {
      this.scheduleTerminal(updated)
    }
    if (!(await this.enqueuePersist(lifecycle.paneKey))) {
      this.persistFailed.add(lifecycle.paneKey)
      throw new OrchestrationError(
        'runtime_unavailable',
        'Could not save Keep open. The terminal stays open on this host until save succeeds.'
      )
    }
    this.persistFailed.delete(lifecycle.paneKey)
    return updated?.terminalAutoClose?.kept === keep
  }

  async setTerminalKeptOpenByPane(
    paneKey: string,
    keep: boolean
  ): Promise<WorkerAutoCloseState | null> {
    const run = this.runForPane(paneKey)
    if (!run) {
      return null
    }
    await this.setTerminalKeptOpen(run.id, keep)
    return this.readTerminal(paneKey)
  }

  async setKeptOpen(sessionId: string, keep: boolean): Promise<WorkerAutoCloseState | null> {
    const run = this.runForSession(sessionId)
    const lifecycle = run?.chatAutoClose
    if (!run || !lifecycle) {
      return null
    }
    const now = this.host.now()
    const idle = automationChatIsPositivelyIdleFromWork(this.host.publishedWork(sessionId))
    const closesAt = keep
      ? null
      : isFinalAutomationRunStatus(run.status) && idle
        ? now + WORKER_AUTO_CLOSE_GRACE_MS
        : null
    const updated = this.write(run.id, sessionId, {
      sessionId,
      workspaceId: run.workspaceId,
      closesAt,
      kept: keep,
      graceStartedAt: keep ? lifecycle.graceStartedAt : idle ? now : null,
      activityGeneration: lifecycle.activityGeneration
    })
    if (updated) {
      this.schedule(updated)
    }
    if (!(await this.enqueuePersist(sessionId))) {
      this.persistFailed.add(sessionId)
      throw new OrchestrationError(
        'runtime_unavailable',
        'Could not save Keep open. The chat stays open on this host until save succeeds.'
      )
    }
    this.persistFailed.delete(sessionId)
    return this.read(sessionId)
  }

  async sweep(): Promise<void> {
    if (this.stopped) {
      return
    }
    const generation = this.generation
    try {
      for (const run of this.store.listAutomationRuns()) {
        const lifecycle = run.chatAutoClose
        if (!lifecycle || this.stopped || generation !== this.generation) {
          continue
        }
        if (this.host.isThreadLinked(lifecycle.sessionId)) {
          this.clearTimer(lifecycle.sessionId)
          this.write(run.id, lifecycle.sessionId, null)
          continue
        }
        if (lifecycle.kept || !isFinalAutomationRunStatus(run.status)) {
          this.clearTimer(lifecycle.sessionId)
        } else if (lifecycle.closesAt === null) {
          this.clearTimer(lifecycle.sessionId)
          this.finish(run.id)
        } else if (lifecycle.closesAt <= this.host.now()) {
          if (!this.closing.has(lifecycle.sessionId)) {
            await this.close(run.id, lifecycle.sessionId, lifecycle)
          }
        } else {
          this.schedule(run)
        }
      }
      for (const run of this.store.listAutomationRuns()) {
        const lifecycle = run.terminalAutoClose
        if (!lifecycle || this.stopped || generation !== this.generation) {
          continue
        }
        const key = terminalTimerKey(lifecycle.paneKey)
        if (lifecycle.kept || !isFinalAutomationRunStatus(run.status)) {
          this.clearTimer(key)
          continue
        }
        const observed = this.host.observeRunTerminal?.({
          paneKey: lifecycle.paneKey,
          workspaceId: lifecycle.workspaceId,
          ptyId: lifecycle.ptyId,
          incarnationId: lifecycle.incarnationId,
          runId: run.id
        })
        if (observed?.work.state === 'busy') {
          this.clearTimer(key)
          if (lifecycle.closesAt !== null) {
            this.writeTerminal(run.id, {
              ...lifecycle,
              closesAt: null,
              activityGeneration: lifecycle.activityGeneration + 1
            })
          }
          continue
        }
        if (observed?.work.state !== 'idle') {
          continue
        }
        if (lifecycle.closesAt === null) {
          this.clearTimer(key)
          this.finish(run.id)
        } else if (lifecycle.closesAt <= this.host.now()) {
          if (!this.closing.has(key)) {
            await this.closeTerminal(run.id, lifecycle)
          }
        } else {
          this.scheduleTerminal(run)
        }
      }
    } catch (error) {
      console.warn('[automations] could not recover run chat countdowns:', error)
    }
  }

  observeWork(sessionId: string): void {
    if (this.stopped) {
      return
    }
    const run = this.runForSession(sessionId)
    const lifecycle = run?.chatAutoClose
    const work = this.host.publishedWork(sessionId)
    if (!run || !lifecycle || lifecycle.kept) {
      return
    }
    if (!work) {
      return
    }
    if (work.working || work.actionablePrompts.length > 0) {
      this.clearTimer(sessionId)
      this.write(run.id, sessionId, {
        sessionId,
        workspaceId: run.workspaceId,
        closesAt: null,
        kept: false,
        graceStartedAt: null,
        activityGeneration: lifecycle.activityGeneration + 1
      })
      void this.enqueuePersist(sessionId).then((ok) => {
        if (!ok) {
          this.persistFailed.add(sessionId)
        }
      })
      return
    }
    if (isFinalAutomationRunStatus(run.status) && lifecycle.closesAt === null) {
      this.finish(run.id)
    }
  }

  private runById(runId: string): ReadonlyAutomationRun | null {
    return this.store.listAutomationRuns().find((run) => run.id === runId) ?? null
  }

  private runForSession(sessionId: string): ReadonlyAutomationRun | null {
    const tracked = this.runsBySession.get(sessionId)
    if (!tracked || this.host.isThreadLinked(sessionId)) {
      return null
    }
    return (
      this.store
        .listAutomationRuns(tracked.automationId)
        .find((run) => run.id === tracked.runId && run.chatAutoClose?.sessionId === sessionId) ??
      null
    )
  }

  private runForPane(paneKey: string): ReadonlyAutomationRun | null {
    return (
      this.store.listAutomationRuns().find((run) => run.terminalAutoClose?.paneKey === paneKey) ??
      null
    )
  }

  private enqueuePersist(sessionId: string): Promise<boolean> {
    this.persistChain = this.persistChain.then(
      () => this.flushLifecycle(sessionId),
      () => this.flushLifecycle(sessionId)
    )
    return this.persistChain
  }

  private async flushLifecycle(sessionId?: string): Promise<boolean> {
    for (let attempt = 0; attempt < PERSIST_ATTEMPTS; attempt += 1) {
      try {
        await this.host.persist()
        if (sessionId) {
          this.persistFailed.delete(sessionId)
        }
        return true
      } catch (error) {
        console.warn('[automations] could not persist run chat auto-close:', error)
      }
    }
    if (sessionId) {
      this.persistFailed.add(sessionId)
    }
    return false
  }

  private write(
    runId: string,
    sessionId: string,
    lifecycle: AutomationRunChatAutoClose | null
  ): ReadonlyAutomationRun | null {
    const run = this.runById(runId)
    const updated = run
      ? this.store.updateAutomationRunChatAutoClose(run, sessionId, lifecycle)
      : null
    if (updated && lifecycle === null) {
      this.runsBySession.delete(sessionId)
    }
    return updated
  }

  private writeTerminal(
    runId: string,
    lifecycle:
      | import('../../shared/automations/history/automation-run').AutomationRunTerminalAutoClose
      | null
  ): ReadonlyAutomationRun | null {
    const run = this.runById(runId)
    return run ? this.store.updateAutomationRunTerminalAutoClose(run, lifecycle) : null
  }

  finish(runId: string): void {
    this.finishChat(runId)
    this.finishTerminal(runId)
  }

  private finishChat(runId: string): void {
    const run = this.runById(runId)
    const lifecycle = run?.chatAutoClose
    const sessionId = lifecycle?.sessionId
    if (
      this.stopped ||
      !run ||
      !lifecycle ||
      lifecycle.kept ||
      lifecycle.closesAt !== null ||
      !isFinalAutomationRunStatus(run.status) ||
      !automationChatIsPositivelyIdleFromWork(this.host.publishedWork(lifecycle.sessionId))
    ) {
      return
    }
    const now = this.host.now()
    const updated = this.write(run.id, lifecycle.sessionId, {
      sessionId: lifecycle.sessionId,
      workspaceId: run.workspaceId,
      closesAt: now + WORKER_AUTO_CLOSE_GRACE_MS,
      kept: false,
      graceStartedAt: now,
      activityGeneration: lifecycle.activityGeneration
    })
    if (updated) {
      this.schedule(updated)
      if (sessionId) {
        void this.enqueuePersist(sessionId).then((ok) => {
          if (!ok) {
            this.persistFailed.add(sessionId)
          }
        })
      }
    }
  }

  private finishTerminal(runId: string): void {
    const run = this.runById(runId)
    const lifecycle = run?.terminalAutoClose
    if (
      this.stopped ||
      !run ||
      !lifecycle ||
      lifecycle.kept ||
      lifecycle.closesAt !== null ||
      !lifecycle.incarnationId ||
      !isFinalAutomationRunStatus(run.status) ||
      !this.host.observeRunTerminal ||
      !this.host.closeRunTerminal
    ) {
      return
    }
    const observed = this.host.observeRunTerminal({
      paneKey: lifecycle.paneKey,
      workspaceId: lifecycle.workspaceId,
      ptyId: lifecycle.ptyId,
      incarnationId: lifecycle.incarnationId,
      runId: run.id
    })
    if (observed?.work.state !== 'idle') {
      return
    }
    const now = this.host.now()
    const updated = this.writeTerminal(runId, {
      ...lifecycle,
      closesAt: now + WORKER_AUTO_CLOSE_GRACE_MS
    })
    if (updated) {
      this.scheduleTerminal(updated)
      void this.enqueuePersist(lifecycle.paneKey).then((ok) => {
        if (!ok) {
          this.persistFailed.add(lifecycle.paneKey)
        }
      })
    }
  }

  private schedule(run: ReadonlyAutomationRun, minimumDelayMs = 0): void {
    const lifecycle = run.chatAutoClose
    if (!lifecycle) {
      return
    }
    this.clearTimer(lifecycle.sessionId)
    if (this.stopped || lifecycle.kept || lifecycle.closesAt === null) {
      return
    }
    const runId = run.id
    const sessionId = lifecycle.sessionId
    const snapshot = lifecycle
    const timer = setTimeout(
      () => {
        this.timers.delete(sessionId)
        void this.close(runId, sessionId, snapshot)
      },
      Math.max(minimumDelayMs, lifecycle.closesAt - this.host.now())
    )
    this.timers.set(sessionId, timer)
  }

  private scheduleTerminal(run: ReadonlyAutomationRun, minimumDelayMs = 0): void {
    const lifecycle = run.terminalAutoClose
    if (!lifecycle) {
      return
    }
    const key = terminalTimerKey(lifecycle.paneKey)
    this.clearTimer(key)
    if (this.stopped || lifecycle.kept || lifecycle.closesAt === null) {
      return
    }
    const runId = run.id
    const snapshot = lifecycle
    const timer = setTimeout(
      () => {
        this.timers.delete(key)
        void this.closeTerminal(runId, snapshot)
      },
      Math.max(minimumDelayMs, lifecycle.closesAt - this.host.now())
    )
    this.timers.set(key, timer)
  }

  private clearTimer(sessionId: string): void {
    clearTimeout(this.timers.get(sessionId))
    this.timers.delete(sessionId)
  }

  private closeStillWanted(
    runId: string,
    sessionId: string,
    snapshot: AutomationRunChatAutoClose
  ): boolean {
    const run = this.runById(runId)
    return (
      !this.stopped &&
      run !== null &&
      isFinalAutomationRunStatus(run.status) &&
      run.chatAutoClose?.sessionId === sessionId &&
      run.chatAutoClose.kept === false &&
      run.chatAutoClose.closesAt === snapshot.closesAt &&
      run.chatAutoClose.activityGeneration === snapshot.activityGeneration &&
      (run.chatAutoClose.workspaceId === null || run.chatAutoClose.workspaceId === run.workspaceId)
    )
  }

  private async close(
    runId: string,
    sessionId: string,
    snapshot: AutomationRunChatAutoClose
  ): Promise<void> {
    if (this.closing.has(sessionId) || !this.closeStillWanted(runId, sessionId, snapshot)) {
      return
    }
    if (this.host.isThreadLinked(sessionId)) {
      this.clearTimer(sessionId)
      this.write(runId, sessionId, null)
      return
    }
    const generation = this.generation
    const active = () => !this.stopped && generation === this.generation
    this.closing.add(sessionId)
    this.clearTimer(sessionId)
    if (
      !(await this.enqueuePersist(sessionId)) ||
      !active() ||
      !this.closeStillWanted(runId, sessionId, snapshot)
    ) {
      if (active()) {
        this.closing.delete(sessionId)
        const current = this.runById(runId)
        if (current) {
          this.schedule(current, CLOSE_RETRY_MS)
        }
      }
      return
    }
    const closesAt = snapshot.closesAt ?? this.host.now()
    try {
      const outcome = await this.host.closeChat({
        runtime: this.runtime,
        sessionId,
        closesAt,
        graceStartedAt: snapshot.graceStartedAt ?? closesAt - WORKER_AUTO_CLOSE_GRACE_MS,
        wanted: () => active() && this.closeStillWanted(runId, sessionId, snapshot)
      })
      if (!active()) {
        return
      }
      if (
        outcome === 'closed' ||
        (outcome === 'abandoned' && this.closeStillWanted(runId, sessionId, snapshot))
      ) {
        this.write(runId, sessionId, null)
      } else if (outcome === 'busy' && this.closeStillWanted(runId, sessionId, snapshot)) {
        const current = this.runById(runId)
        this.write(runId, sessionId, {
          sessionId,
          workspaceId: current?.workspaceId ?? null,
          closesAt: null,
          kept: false,
          graceStartedAt: null,
          activityGeneration: snapshot.activityGeneration
        })
      }
    } catch (error) {
      console.warn('[automations] could not close a finished run chat:', error)
    } finally {
      if (active()) {
        this.closing.delete(sessionId)
        this.observeWork(sessionId)
        const current = this.runById(runId)
        if (current?.chatAutoClose?.sessionId === sessionId) {
          this.schedule(current, CLOSE_RETRY_MS)
        }
      }
    }
  }

  private terminalCloseStillWanted(
    runId: string,
    snapshot: AutomationRunTerminalAutoClose
  ): boolean {
    const run = this.runById(runId)
    const lifecycle = run?.terminalAutoClose
    return (
      !this.stopped &&
      run !== null &&
      isFinalAutomationRunStatus(run.status) &&
      lifecycle != null &&
      lifecycle.kept === false &&
      lifecycle.closesAt === snapshot.closesAt &&
      lifecycle.activityGeneration === snapshot.activityGeneration &&
      lifecycle.paneKey === snapshot.paneKey &&
      lifecycle.ptyId === snapshot.ptyId &&
      lifecycle.incarnationId === snapshot.incarnationId
    )
  }

  private async closeTerminal(
    runId: string,
    snapshot: AutomationRunTerminalAutoClose
  ): Promise<void> {
    const key = terminalTimerKey(snapshot.paneKey)
    if (this.closing.has(key) || !this.terminalCloseStillWanted(runId, snapshot)) {
      return
    }
    if (!this.host.closeRunTerminal || !snapshot.incarnationId) {
      return
    }
    const generation = this.generation
    const active = () => !this.stopped && generation === this.generation
    this.closing.add(key)
    this.clearTimer(key)
    const current = this.runById(runId)
    if (!current || !active() || !this.terminalCloseStillWanted(runId, snapshot)) {
      this.closing.delete(key)
      return
    }
    try {
      const result = await this.host.closeRunTerminal({
        expected: {
          paneKey: snapshot.paneKey,
          workspaceId: snapshot.workspaceId,
          ptyId: snapshot.ptyId,
          incarnationId: snapshot.incarnationId,
          runId
        },
        run: current,
        wanted: () => active() && this.terminalCloseStillWanted(runId, snapshot)
      })
      if (!active()) {
        return
      }
      if (result.closed) {
        this.writeTerminal(runId, null)
        return
      }
      if (!result.closed && result.reason.startsWith('work-')) {
        this.writeTerminal(runId, {
          ...snapshot,
          closesAt: null,
          activityGeneration: snapshot.activityGeneration + 1
        })
      }
    } catch (error) {
      console.warn('[automations] could not close a finished run terminal:', error)
    } finally {
      if (active()) {
        this.closing.delete(key)
        const latest = this.runById(runId)
        if (latest?.terminalAutoClose?.paneKey === snapshot.paneKey) {
          this.scheduleTerminal(latest, CLOSE_RETRY_MS)
        }
      }
    }
  }
}

function automationChatIsPositivelyIdleFromWork(
  work: { working: boolean; actionablePrompts: readonly unknown[] } | null
): boolean {
  return work != null && !work.working && work.actionablePrompts.length === 0
}
