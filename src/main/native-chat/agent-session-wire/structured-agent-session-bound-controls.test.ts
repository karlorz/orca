import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { commandReceiptScope } from '../agent-session-journal/writing/command-receipt-schema'
import { recordedBoundControlReceipt } from './structured-agent-session-bound-control-receipts'
import { eventually } from './host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION } from './host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  BOUND_CALLER,
  BOUND_NATIVE,
  OTHER_CALLER,
  boundSend,
  boundStop,
  openBoundControlRig,
  controlReceiptOf
} from './structured-agent-session-bound-control.test-fixture'
import { randomUUID } from 'node:crypto'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { SqlAgentSessionJournal } from '../agent-session-journal/store/journal-sql-store'
import { JournalIndeterminateWriteError, JournalSqlOwner } from '../agent-session-journal/journal-sql-owner'
import { writeJournalAutomaticSubmission } from '../agent-session-journal/submissions/journal-sql-automatic-submission'
import { journalOwnSpansCoverSequence } from '../agent-session-journal/writing/journal-writer-changes'
import type {
  JournalCommitCapture,
  JournalCommittedSpan,
  JournalWriterCommit
} from '../agent-session-journal/writing/journal-writer-changes'
import type { JournalWriterStep } from '../agent-session-journal/writing/journal-writer-step'
import type { JournalWriterCommand } from '../agent-session-journal/writing/journal-writer-command'
import type {
  JournalSqlLaneCut,
  JournalSqlLaneGuard
} from '../agent-session-journal/database/journal-sql-database'
import type { FakeFrame } from '../../acp/process/testing/acp-scripted-agent.test-support'

let rig: Awaited<ReturnType<typeof openBoundControlRig>>

beforeEach(async () => {
  rig = await openBoundControlRig()
})

afterEach(async () => {
  await rig.dispose()
})

describe('bound Grok controls through real host, store, journal, ACP adapter and synthetic transport', () => {
  it('holds bound follow-up provider write fail-closed with typed unwritten journal state and exact replay without redelivery', async () => {
    const target = await rig.target()
    expect(target.sessionId).not.toBe(target.nativeSessionId)
    expect(target.nativeSessionId).toBe(BOUND_NATIVE)
    const beforePrompts = rig.promptFrames().length
    const params = boundSend(target, 'held unwritten follow-up')

    const result = await rig.host.send(BOUND_CALLER, params)
    expect(result.ok).toBe(true)
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    if (result.ok) {
      const receipt = controlReceiptOf(result.value)
      expect(receipt?.clientOperationId).toBe(params.envelope.clientOperationId)
      expect(receipt?.target).toEqual(target)
      expect(receipt?.state).toBe('unconfirmed')
      expect('submission' in result.value).toBe(true)
      if ('submission' in result.value) {
        expect(result.value.submission.dispatchState).toBe('rejected')
        expect(Object.keys(result.value.submission)).not.toContain('directHandover')
      }
    }

    const replay = await rig.host.send(BOUND_CALLER, params)
    expect(replay).toMatchObject({ ok: true, replayed: true })
    if (replay.ok) {
      expect(controlReceiptOf(replay.value)?.state).toBe('unconfirmed')
      expect(controlReceiptOf(replay.value)?.target).toEqual(target)
      expect(controlReceiptOf(replay.value)?.clientOperationId).toBe(
        params.envelope.clientOperationId
      )
    }
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  }, 20_000)

  it.each([
    'nativeSessionId',
    'turnId',
    'runtimeFence',
    'acquisitionGeneration',
    'revision',
    'runtimeId',
    'executionHostId',
    'token'
  ] as const)('refuses forged or stale target field %s with zero prompt effects', async (field) => {
    const current = await rig.target()
    const forged = {
      ...current,
      [field]:
        typeof current[field] === 'number'
          ? Number(current[field]) + 10
          : `${String(current[field])}-other`
    }
    const beforePrompts = rig.promptFrames().length
    expect(await rig.host.send(BOUND_CALLER, boundSend(forged))).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  })

  it('refuses envelope/target fence mismatch and cross-caller send/cancel replay with zero new effects', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'caller-bound')
    const beforePrompts = rig.promptFrames().length

    const mismatched = {
      ...params,
      envelope: { ...params.envelope, expectedRuntimeFence: target.runtimeFence + 1 }
    }
    expect(await rig.host.send(BOUND_CALLER, mismatched)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid' }
    })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)

    expect((await rig.host.send(BOUND_CALLER, params)).ok).toBe(true)
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    expect(await rig.host.send(OTHER_CALLER, params)).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)

    const idleTarget = await rig.target()
    const stopParams = boundStop(idleTarget)
    expect((await rig.host.cancel(BOUND_CALLER, stopParams)).ok).toBe(true)
    const beforeCancels = rig.cancelFrames().length
    expect(await rig.host.cancel(OTHER_CALLER, stopParams)).toMatchObject({ ok: false })
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
  }, 20_000)

  it('rejects payload fingerprint conflicts without repeating effects', async () => {
    const target = await rig.target()
    const first = boundSend(target, 'first body')
    expect((await rig.host.send(BOUND_CALLER, first)).ok).toBe(true)
    const beforePrompts = rig.promptFrames().length

    const changed = boundSend(target, 'second body with same operation id')
    const conflicted = {
      ...changed,
      envelope: {
        ...changed.envelope,
        clientOperationId: first.envelope.clientOperationId,
        payloadFingerprint: first.envelope.payloadFingerprint
      }
    }
    expect(await rig.host.send(BOUND_CALLER, conflicted)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_conflict' }
    })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  }, 20_000)

  it('refuses active follow-up while a real turn is open and while an ACP permission prompt is pending', async () => {
    const turn = await rig.startRealTurn('long running turn')
    const target = await rig.target()
    expect(target.turnId).not.toBeNull()
    const busyResult = await rig.controlResult()
    expect(busyResult).toMatchObject({ supported: true, canFollowUp: false })
    const beforePrompts = rig.promptFrames().length
    expect(await rig.host.send(BOUND_CALLER, boundSend(target))).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)

    const agent = rig.currentScriptedAgent()
    const permissionPromise = agent
      .request(900_001, 'session/request_permission', {
        sessionId: BOUND_NATIVE,
        toolCall: { toolCallId: 'call-bound-1', title: 'Write MEMORY.md' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
        ]
      })
      .catch(() => undefined)
    await eventually(async () => {
      if (rig.adapter.controlBinding(HOST_TEST_SESSION)?.promptPending !== true) {
        throw new Error('ACP permission prompt not pending yet')
      }
    })
    expect(rig.adapter.controlBinding(HOST_TEST_SESSION)?.canFollowUp).toBe(false)
    const beforePendingSendPrompts = rig.promptFrames().length
    const freshWhilePending = await rig.controlResult()
    if (freshWhilePending.supported) {
      expect(await rig.host.send(BOUND_CALLER, boundSend(freshWhilePending.target))).toMatchObject({
        ok: false
      })
    }
    expect(rig.promptFrames()).toHaveLength(beforePendingSendPrompts)

    await rig.finishRealTurn(turn.id, 'end_turn')
    void permissionPromise
  }, 25_000)

  it('refuses stale turn Stop when another turn now runs, never cancelling the later turn', async () => {
    const firstTurn = await rig.startRealTurn('turn one')
    const busyTarget = await rig.target()
    expect(busyTarget.turnId).not.toBeNull()
    await rig.finishRealTurn(firstTurn.id, 'end_turn')
    const secondTurn = await rig.startRealTurn('turn two')

    const beforeCancels = rig.cancelFrames().length
    expect(await rig.host.cancel(BOUND_CALLER, boundStop(busyTarget))).toMatchObject({ ok: false })
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
    expect(rig.adapter.controlBinding(HOST_TEST_SESSION)).not.toBeNull()
    await rig.finishRealTurn(secondTurn.id, 'end_turn')
  }, 20_000)

  it('records idle Stop as notRunning without cancelling and replays it after child disposal', async () => {
    const idleTarget = await rig.target()
    expect(idleTarget.turnId).toBeNull()
    const beforeCancels = rig.cancelFrames().length
    const params = boundStop(idleTarget)
    const first = await rig.host.cancel(BOUND_CALLER, params)
    expect(first).toMatchObject({
      ok: true,
      value: { cancelled: false }
    })
    if (first.ok) {
      expect(controlReceiptOf(first.value)?.state).toBe('notRunning')
    }
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)

    await rig.router.closeSession(idleTarget.sessionId)
    const replay = await rig.host.cancel(BOUND_CALLER, params)
    expect(replay).toMatchObject({ ok: true, replayed: true })
    if (replay.ok) {
      expect(controlReceiptOf(replay.value)?.state).toBe('notRunning')
    }
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
  }, 20_000)

  it('fails closed on first-run active bound Stop with unchanged ledger, command receipt, journal and provider state', async () => {
    const turn = await rig.startRealTurn('active bound stop held')
    const target = await rig.target()
    expect(target.turnId).not.toBeNull()
    const params = boundStop(target)
    const session = rig.session()!
    const beforePrompts = rig.promptFrames().length
    const beforeCancels = rig.cancelFrames().length
    const beforeCursor = session.journal.cursor()
    const beforeStopRevision = session.journal.stopMarks.revision()
    const scope = commandReceiptScope(BOUND_CALLER.callerKey, 'global')

    const commandBefore = await rig.store.readCommandReceipt(
      scope,
      params.envelope.clientOperationId
    )
    expect(commandBefore.verdict).toBe('absent')
    expect(
      rig.store.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)
    ).toBeNull()

    const result = await rig.host.cancel(BOUND_CALLER, params)
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid' }
    })
    // Repeat stays first-run fail-closed; never converted into a durable operation row.
    expect(await rig.host.cancel(BOUND_CALLER, params)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid' }
    })

    expect(
      rig.store.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)
    ).toBeNull()
    expect(
      (await rig.store.readCommandReceipt(scope, params.envelope.clientOperationId)).verdict
    ).toBe('absent')
    expect(session.journal.cursor()).toEqual(beforeCursor)
    expect(session.journal.stopMarks.revision()).toBe(beforeStopRevision)
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    expect(rig.adapter.controlBinding(HOST_TEST_SESSION)?.turnId).not.toBeNull()
    await rig.completeTurnOutsideLane(turn.id, 'end_turn')
  }, 20_000)

  it('answers read-only active bound Stop replay only from exact persisted correlation and never reruns unreadable rows', async () => {
    const turn = await rig.startRealTurn('active replay source turn')
    const target = await rig.target()
    const params = boundStop(target)
    const fields = { turnId: target.turnId!, expectedControlTarget: target }
    const hostFingerprint = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.cancel',
      sessionId: target.sessionId,
      fields
    })
    const savedReceipt = {
      target,
      clientOperationId: params.envelope.clientOperationId,
      state: 'stopped' as const
    }
    const receiptHandle = rig.store.operationOutcomeReceipt({
      callerKey: BOUND_CALLER.callerKey,
      operationId: params.envelope.clientOperationId,
      fingerprint: hostFingerprint,
      now: Date.now(),
      operationIdScope: 'global',
      outcome: {
        status: 'succeeded',
        sessionId: target.sessionId,
        boundControl: { receipt: savedReceipt, cancelled: true }
      }
    })
    await rig.store.commitOperationReceipt(receiptHandle)

    const beforeCancels = rig.cancelFrames().length
    const beforePrompts = rig.promptFrames().length
    const replayed = await rig.host.cancel(BOUND_CALLER, params)
    expect(replayed).toMatchObject({ ok: true, replayed: true })
    if (replayed.ok) {
      expect(replayed.value.cancelled).toBe(true)
      expect(controlReceiptOf(replayed.value)).toEqual(savedReceipt)
    }
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
    expect(rig.promptFrames()).toHaveLength(beforePrompts)

    // Same operation id with conflicting envelope fingerprint refuses without effect or rerun.
    const conflict = { ...params, envelope: { ...params.envelope, payloadFingerprint: '0'.repeat(64) } }
    expect((await rig.host.cancel(BOUND_CALLER, conflict)).ok).toBe(false)
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
    await rig.completeTurnOutsideLane(turn.id, 'end_turn')
  }, 20_000)

  it('reopens and replaces the real ACP child, rejecting old generation and native identity while replaying prior receipts', async () => {
    const priorTarget = await rig.target()
    const priorParams = boundSend(priorTarget, 'before reopen')
    expect((await rig.host.send(BOUND_CALLER, priorParams)).ok).toBe(true)
    const promptsBeforeReopen = rig.promptFrames().length

    const { target: reopenedTarget } = await rig.reopenRealChild()
    expect(reopenedTarget.acquisitionGeneration).not.toBe(priorTarget.acquisitionGeneration)
    expect(reopenedTarget.nativeSessionId).not.toBe(reopenedTarget.sessionId)

    expect(await rig.host.send(BOUND_CALLER, boundSend(priorTarget))).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(promptsBeforeReopen)

    const replayOld = await rig.host.send(BOUND_CALLER, priorParams)
    expect(replayOld).toMatchObject({ ok: true, replayed: true })
    expect(rig.promptFrames()).toHaveLength(promptsBeforeReopen)

    const newSend = boundSend(reopenedTarget, 'after reopen')
    const newResult = await rig.host.send(BOUND_CALLER, newSend)
    expect(newResult.ok).toBe(true)
    if (newResult.ok) {
      expect(controlReceiptOf(newResult.value)?.target).toEqual(reopenedTarget)
      expect(controlReceiptOf(newResult.value)?.state).toBe('unconfirmed')
    }
    // Bound provider write held fail-closed even on reopened target: zero prompt frames written.
    expect(rig.promptFrames()).toHaveLength(promptsBeforeReopen)
  }, 30_000)

  it('replays durable receipts after real database close/reopen and fresh host from disk while refusing stale runtime targets', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'persist me durably')
    const beforePrompts = rig.promptFrames().length
    expect((await rig.host.send(BOUND_CALLER, params)).ok).toBe(true)
    // Bound provider write is held fail-closed: operation row is durable while zero prompt frames were written.
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    const promptsAfterTurn = rig.promptFrames().length

    const storeBefore = rig.store
    const rowBefore = storeBefore.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)
    expect(rowBefore).not.toBeNull()

    // Genuine SQLite database close + reopen from disk and fresh StructuredAgentSessionHost on same files.
    await rig.crashRestartFromDisk()
    expect(rig.store).not.toBe(storeBefore)
    expect(rig.host.deps.store).toBe(rig.store)
    const rowAfter = rig.store.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)
    expect(rowAfter).not.toBeNull()
    expect(rowAfter?.callerKey).toBe(BOUND_CALLER.callerKey)
    expect(rowAfter?.operationId).toBe(params.envelope.clientOperationId)

    const replay = await rig.host.send(BOUND_CALLER, params)
    expect(replay).toMatchObject({ ok: true, replayed: true })
    if (replay.ok) {
      const receipt = controlReceiptOf(replay.value)
      expect(receipt?.clientOperationId).toBe(params.envelope.clientOperationId)
      expect(receipt?.target).toEqual(target)
    }
    expect(rig.promptFrames()).toHaveLength(promptsAfterTurn)

    // Same old runtime target refused for a NEW operation on the restarted host's runtime id, zero effect.
    expect(await rig.host.send(BOUND_CALLER, boundSend(target, 'stale runtime new op'))).toMatchObject({
      ok: false
    })
    expect(rig.promptFrames()).toHaveLength(promptsAfterTurn)
    expect(rig.store.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)).not.toBeNull()
  }, 25_000)

  it('narrows malformed boundControl payloads at replay read with zero new effect and never drops the row', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'malformed payload guard')
    expect((await rig.host.send(BOUND_CALLER, params)).ok).toBe(true)
    const beforePrompts = rig.promptFrames().length

    expect(
      recordedBoundControlReceipt({
        status: 'succeeded',
        sessionId: target.sessionId,
        boundControl: { receipt: { state: 'bogus' } }
      })
    ).toBeNull()
    expect(
      recordedBoundControlReceipt({
        status: 'succeeded',
        sessionId: target.sessionId,
        boundControl: {
          receipt: { target, clientOperationId: params.envelope.clientOperationId, state: 'delivered' },
          extra: true
        }
      })
    ).toBeNull()

    await rig.store.recordOperationOutcome({
      callerKey: BOUND_CALLER.callerKey,
      operationId: params.envelope.clientOperationId,
      outcome: {
        status: 'succeeded',
        sessionId: target.sessionId,
        boundControl: { receipt: { corrupted: true } }
      }
    })

    // Genuine SQLite close/reopen from disk: malformed optional payload must not drop the persisted row.
    const storeBefore = rig.store
    await rig.crashRestartFromDisk()
    expect(rig.store).not.toBe(storeBefore)
    expect(rig.host.deps.store).toBe(rig.store)
    expect(rig.store.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)).not.toBeNull()

    expect(await rig.host.send(BOUND_CALLER, params)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_unknown' }
    })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    // Repeated replay stays conservative with zero effect and keeps the durable row.
    expect(await rig.host.send(BOUND_CALLER, params)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_unknown' }
    })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    expect(rig.store.getOperationRow(BOUND_CALLER.callerKey, params.envelope.clientOperationId)).not.toBeNull()
  }, 20_000)

  it('refuses every unsupported optional send behavior field before admission with zero ledger or journal writes', async () => {
    const target = await rig.target()
    const beforePrompts = rig.promptFrames().length
    const session = rig.session()!
    const cases: Record<string, unknown>[] = [
      { options: { model: 'grok-4' } },
      { selection: { model: 'grok-4' } },
      { optionsAgent: 'grok' },
      { targetSelection: { agent: 'grok' } },
      { usageLimitContinuationOfTurnItemId: 'turn-item-123' },
      { usageLimitContinuation: { turnItemId: 'turn-item-123', resetsAt: 1_800_000_000_000, resetFromSwitch: true } },
      { delivery: 'queue-if-active' },
      { retryUnknown: true }
    ]
    for (const extra of cases) {
      const base = boundSend(target, 'strict direct option negative')
      const params = { ...base, ...extra }
      const result = await rig.host.send(BOUND_CALLER, params as Parameters<typeof rig.host.send>[1])
      expect(result).toMatchObject({
        ok: false,
        refusal: { code: 'agent_session_operation_invalid' }
      })
      expect(await session.journal.reads.submission(base.envelope.clientOperationId)).toBeNull()
      expect(
        rig.store.getOperationRow(BOUND_CALLER.callerKey, base.envelope.clientOperationId)
      ).toBeNull()
    }
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  }, 20_000)

  it('fails closed after child close without starting a new child or writing prompts', async () => {
    const target = await rig.target()
    const beforePrompts = rig.promptFrames().length
    await rig.router.closeSession(target.sessionId)
    await eventually(async () => {
      const result = await rig.controlResult(BOUND_NATIVE)
      if (result.supported) {
        throw new Error('control target still supported after close')
      }
    })
    expect(await rig.host.send(BOUND_CALLER, boundSend(target))).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  }, 20_000)
})


function spanFixture(overrides: Partial<JournalCommittedSpan> = {}): JournalCommittedSpan {
  return {
    sessionId: 's1',
    ownerToken: 'tok1',
    physicalEpochBefore: 'phys',
    physicalEpochAfter: 'phys',
    publicEpochBefore: 'pub',
    publicEpochAfter: 'pub',
    beforeSequence: 0,
    afterSequence: 1,
    publicBeforeSequence: 0,
    publicAfterSequence: 1,
    contextBoundaryBefore: 0,
    contextBoundaryAfter: 0,
    crossedEpoch: false,
    ...overrides
  }
}

async function openIsolatedJournal(tag: string): Promise<SqlAgentSessionJournal> {
  const base = rig.session()?.journal
  if (!base) {
    throw new Error('expected live host journal to copy identity from')
  }
  const database = rig.host.deps.journalDatabase
  return SqlAgentSessionJournal.open({
    database,
    identity: { ...base.identity, sessionId: `a5-span-${tag}-${randomUUID()}` }
  })
}

async function closeQuietly(journal: SqlAgentSessionJournal): Promise<void> {
  await journal.close().catch(() => undefined)
}

function appendOne(journal: SqlAgentSessionJournal, label: string, capture?: JournalCommitCapture) {
  return journal.appendItem(
    { provider: 'orca', clientMessageId: `${label}-${randomUUID()}` },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: label }]
    },
    { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
    undefined,
    capture
  )
}

function itemSteps(count: number, label: string): JournalWriterStep[] {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'item' as const,
    reservedBytes: 16_384,
    identity: { provider: 'orca' as const, clientMessageId: `${label}-${i}-${randomUUID()}` },
    body: {
      kind: 'message' as const,
      role: 'assistant' as const,
      state: 'completed' as const,
      blocks: [{ type: 'text' as const, text: `${label} item ${i}` }]
    },
    options: { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  }))
}

function handleCut(journal: SqlAgentSessionJournal): JournalSqlLaneCut {
  const physical = journal.physicalCursor()
  const pub = journal.cursor()
  return {
    physicalEpoch: physical.epoch,
    physicalSequence: physical.sequence,
    publicEpoch: pub.epoch,
    publicSequence: pub.sequence
  }
}

async function dbCut(journal: SqlAgentSessionJournal): Promise<JournalSqlLaneCut> {
  const physical = await journal.reads.physicalCursor()
  const pub = journal.cursor()
  return {
    physicalEpoch: physical.epoch,
    physicalSequence: physical.sequence,
    publicEpoch: pub.epoch,
    publicSequence: pub.sequence
  }
}

function makeSpanCapture(journal: SqlAgentSessionJournal, guard: JournalSqlLaneGuard, cap = 64) {
  const spans: JournalCommittedSpan[] = []
  const commits: JournalWriterCommit[] = []
  const reasons: string[] = []
  let writes = 0
  let failed: string | null = null
  const capture: JournalCommitCapture = {
    laneToken: guard,
    beginWrite: () => {
      writes += 1
    },
    recordCommit: (commit) => {
      commits.push(commit)
      if (!commit.committedSpan) {
        failed ??= 'missing_committed_span'
        reasons.push('missing_committed_span')
        capture.invalidate('missing_committed_span')
        return
      }
      if (spans.length >= cap) {
        failed ??= 'span_cap_exceeded'
        capture.invalidate('span_cap_exceeded')
        return
      }
      spans.push(commit.committedSpan)
    },
    invalidate: (reason) => {
      failed ??= reason
      reasons.push(reason)
      journal.invalidateLaneGuard(guard, reason)
    }
  }
  return { capture, spans, commits, reasons, getWrites: () => writes, getFailed: () => failed }
}

describe('A5 B1 committedSpan provenance, journalOwnSpansCoverSequence and lane barrier', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('[pure predicate] covers exact variable-count spans and rejects gaps, overlaps, ranges, epochs and overflow', () => {
    const cover = journalOwnSpansCoverSequence
    const s1 = (before: number, after: number, extra: Partial<JournalCommittedSpan> = {}) =>
      spanFixture({
        beforeSequence: before,
        afterSequence: after,
        publicBeforeSequence: before,
        publicAfterSequence: after,
        ...extra
      })
    // from=10, to=18 tiled by [10,12], zero-width [12,12], [12,15], [15,18].
    const exact = [s1(10, 12), s1(12, 12), s1(12, 15), s1(15, 18)]
    expect(cover(exact, 's1', 'tok1', 10, 18, 'pub')).toBe(true)
    expect(cover([...exact].reverse(), 's1', 'tok1', 10, 18, 'pub')).toBe(true)
    // Gap, overlap and out-of-range spans fail.
    const gap = [exact[0]!, s1(13, 18)]
    const overlap = [exact[0]!, s1(11, 18)]
    const outOfRange = [s1(9, 18)]
    expect(cover(gap, 's1', 'tok1', 10, 18, 'pub')).toBe(false)
    expect(cover(overlap, 's1', 'tok1', 10, 18, 'pub')).toBe(false)
    expect(cover(outOfRange, 's1', 'tok1', 10, 18, 'pub')).toBe(false)
    // crossedEpoch, physical epoch change, context boundary change fail closed.
    const crossed = [s1(10, 18, { crossedEpoch: true })]
    const physJump = [s1(10, 18, { physicalEpochBefore: 'p1', physicalEpochAfter: 'p2' })]
    const ctxJump = [s1(10, 18, { contextBoundaryBefore: 1, contextBoundaryAfter: 2 })]
    expect(cover(crossed, 's1', 'tok1', 10, 18, 'pub')).toBe(false)
    expect(cover(physJump, 's1', 'tok1', 10, 18, 'pub')).toBe(false)
    expect(cover(ctxJump, 's1', 'tok1', 10, 18, 'pub')).toBe(false)
    // Token, sessionId, publicEpoch mismatches fail.
    expect(cover(exact, 'other-session', 'tok1', 10, 18, 'pub')).toBe(false)
    expect(cover(exact, 's1', 'other-token', 10, 18, 'pub')).toBe(false)
    expect(cover(exact, 's1', 'tok1', 10, 18, 'other-public-epoch')).toBe(false)
    // from === to is empty coverage (only zero-width spans inside bounds allowed).
    const pointSpan = s1(10, 10)
    expect(cover([], 's1', 'tok1', 10, 10, 'pub')).toBe(true)
    expect(cover([pointSpan], 's1', 'tok1', 10, 10, 'pub')).toBe(true)
    expect(cover(exact, 's1', 'tok1', 10, 10, 'pub')).toBe(false)
    // Unsafe integers and inverted ranges fail.
    expect(cover(exact, 's1', 'tok1', 10, Number.MAX_SAFE_INTEGER, 'pub')).toBe(false)
    expect(cover(exact, 's1', 'tok1', 18, 10, 'pub')).toBe(false)
    expect(cover([], 's1', 'tok1', -1, 0, 'pub')).toBe(false)
  })

  it('[real worker] proves a zero-row edit-lease commit carries crossedEpoch=false and zero-width span', async () => {
    const j = await openIsolatedJournal('zero-row')
    // Normalize lease state BEFORE creating guard so unguarded admission cannot invalidate the guard.
    await j.write({ kind: 'edit-lease', operation: { kind: 'release-owner' } })
    const guard = j.beginLaneGuard()
    try {
      expect(j.laneGuardSnapshot(guard)?.valid).toBe(true)
      expect(j.laneGuardSnapshot(guard)?.ownWriteAdmissions).toBe(0)
      const c = makeSpanCapture(j, guard)
      // Second release-owner with no lease held is a guaranteed zero-row command on this fresh journal.
      const commit = await j.write(
        { kind: 'edit-lease', operation: { kind: 'release-owner' } },
        undefined,
        c.capture
      )
      expect(c.getWrites()).toBe(1)
      expect(c.spans).toHaveLength(1)
      const span = c.spans[0]!
      expect(span.crossedEpoch).toBe(false)
      expect(span.beforeSequence).toBe(span.afterSequence)
      expect(span.afterSequence).toBe(commit.cursor.sequence)
      expect(commit.items).toEqual([])
      expect(commit.inputChanged).toBe(false)
      const afterSnap = j.laneGuardSnapshot(guard)
      expect(afterSnap?.valid).toBe(true)
      expect(afterSnap?.ownWriteAdmissions).toBe(1)
      expect(
        journalOwnSpansCoverSequence(
          c.spans,
          j.identity.sessionId,
          j.observationHandle(),
          span.beforeSequence,
          span.afterSequence,
          j.cursor().epoch
        )
      ).toBe(true)
    } finally {
      j.closeLaneGuard(guard)
      await closeQuietly(j)
    }
  }, 20_000)

  it('[real worker] proves a one-row append and a multi-row steps command each commit one same-epoch span', async () => {
    const j = await openIsolatedJournal('one-multi')
    const guard = j.beginLaneGuard()
    try {
      const c = makeSpanCapture(j, guard)
      const one = await appendOne(j, 'one-row', c.capture)
      expect(c.spans).toHaveLength(1)
      expect(c.spans[0]!.crossedEpoch).toBe(false)
      expect(c.spans[0]!.afterSequence).toBe(c.spans[0]!.beforeSequence + 1)
      expect(one.cursor.sequence).toBe(c.spans[0]!.afterSequence)

      const multi = await j.write(
        { kind: 'steps', steps: itemSteps(4, 'multi') },
        undefined,
        c.capture
      )
      // ONE lane admission and ONE commit observation for the whole multi-row steps command.
      expect(c.getWrites()).toBe(2)
      expect(c.spans).toHaveLength(2)
      expect(c.commits[1]).toBe(multi)
      const multiSpan = c.spans[1]!
      expect(multiSpan.crossedEpoch).toBe(false)
      expect(multiSpan.afterSequence).toBeGreaterThan(multiSpan.beforeSequence)
      expect(multiSpan.afterSequence).toBe(multi.cursor.sequence)
      expect(multiSpan.publicBeforeSequence).toBe(multiSpan.beforeSequence)
      expect(multiSpan.publicAfterSequence).toBe(multiSpan.afterSequence)

      const expected = handleCut(j)
      expect(
        journalOwnSpansCoverSequence(
          c.spans,
          j.identity.sessionId,
          j.observationHandle(),
          c.spans[0]!.beforeSequence,
          expected.physicalSequence,
          expected.publicEpoch
        )
      ).toBe(true)
      expect(j.laneGuardSnapshot(guard)?.ownWriteAdmissions).toBe(2)
    } finally {
      j.closeLaneGuard(guard)
      await closeQuietly(j)
    }
  }, 30_000)

  it('[real worker] runs final lane barrier after variable-count own writes drain with exact span cover', async () => {
    const j = await openIsolatedJournal('variable')
    const guard = j.beginLaneGuard()
    try {
      const startCut = handleCut(j)
      const c = makeSpanCapture(j, guard)
      for (const count of [1, 3, 2, 4]) {
        await j.write(
          { kind: 'steps', steps: itemSteps(count, `batch-${count}`) },
          undefined,
          c.capture
        )
      }
      await appendOne(j, 'tail-one', c.capture)
      expect(c.spans).toHaveLength(5)
      expect(c.getWrites()).toBe(5)
      expect(c.getFailed()).toBeNull()
      const endCut = handleCut(j)
      expect(
        journalOwnSpansCoverSequence(
          c.spans,
          j.identity.sessionId,
          j.observationHandle(),
          startCut.physicalSequence,
          endCut.physicalSequence,
          endCut.publicEpoch
        )
      ).toBe(true)

      let admitRan = false
      let inside: {
        pending: number
        activeTicket: number
        completedTicket: number
        barrierTicket: number
      } | null = null
      const pendingBarrier = j.runLaneBarrier(
        guard,
        handleCut(j),
        () => dbCut(j),
        (cut) => {
          admitRan = true
          const laneState = j.laneAdmissionState()
          const snap = j.laneGuardSnapshot(guard)
          expect(cut.physicalSequence).toBe(endCut.physicalSequence)
          expect(snap).not.toBeNull()
          expect(cut).toEqual(handleCut(j))
          inside = {
            pending: laneState.pending,
            activeTicket: laneState.activeTicket,
            completedTicket: laneState.completedTicket,
            barrierTicket: snap!.barrierTicket
          }
          return 'BARRIER_OK'
        }
      )
      // Barrier admission is enqueued on the lane, never run synchronously inline.
      expect(admitRan).toBe(false)
      expect(await pendingBarrier).toBe('BARRIER_OK')
      expect(admitRan).toBe(true)
      expect(inside).not.toBeNull()
      expect(inside!.pending).toBe(1)
      expect(inside!.activeTicket).toBe(inside!.barrierTicket)
      expect(inside!.completedTicket).toBe(inside!.barrierTicket - 1)
      const afterState = j.laneAdmissionState()
      expect(afterState.pending).toBe(0)
      expect(afterState.activeTicket).toBe(0)
    } finally {
      j.closeLaneGuard(guard)
      await closeQuietly(j)
    }
  }, 30_000)

  it('[real worker] flags context-clear spans crossedEpoch=true and proves clean projected public epochs', async () => {
    const j = await openIsolatedJournal('ctx-boundary')
    const guards: JournalSqlLaneGuard[] = []
    try {
      for (let i = 0; i < 2; i += 1) {
        const g = j.beginLaneGuard()
        guards.push(g)
        const c = makeSpanCapture(j, g)
        const pubBefore = j.cursor()
        const physBefore = j.physicalCursor()
        await j.write(
          {
            kind: 'context-clear',
            boundary: {
              operationId: `ctx-clear-${i}-${randomUUID()}`,
              afterFence: 1,
              clearedAt: 1_700_000_000_000 + i
            }
          },
          undefined,
          c.capture
        )
        const pubAfter = j.cursor()
        expect(c.spans).toHaveLength(1)
        const span = c.spans[0]!
        expect(span.crossedEpoch).toBe(true)
        expect(span.contextBoundaryAfter).toBeGreaterThan(span.contextBoundaryBefore)
        // publicEpochBefore maps the pre-command context boundary, never the post-clear one.
        expect(span.publicEpochBefore).toBe(pubBefore.epoch)
        expect(span.publicBeforeSequence).toBe(pubBefore.sequence)
        expect(span.publicEpochAfter).toBe(pubAfter.epoch)
        expect(span.physicalEpochBefore).toBe(physBefore.epoch)
        expect(span.physicalEpochAfter).toBe(j.physicalCursor().epoch)
        expect(span.physicalEpochBefore).toBe(span.physicalEpochAfter)
        if (i === 1) {
          // Non-zero boundary 1->2 projects a distinct public context epoch.
          expect(span.contextBoundaryBefore).toBeGreaterThan(0)
          expect(span.publicEpochBefore).not.toBe(span.publicEpochAfter)
        }
        j.closeLaneGuard(g)
      }
      expect(j.cursor().epoch).not.toBe(j.physicalCursor().epoch)
      expect(j.cursor().epoch.startsWith('context-v1:')).toBe(true)

      // Normal append after context clears has same-epoch physical and projected public spans.
      const g = j.beginLaneGuard()
      guards.push(g)
      const c = makeSpanCapture(j, g)
      const startSeq = j.physicalCursor().sequence
      await appendOne(j, 'post-context-append', c.capture)
      expect(c.spans).toHaveLength(1)
      const span = c.spans[0]!
      expect(span.crossedEpoch).toBe(false)
      expect(span.physicalEpochBefore).toBe(j.physicalCursor().epoch)
      expect(span.physicalEpochAfter).toBe(j.physicalCursor().epoch)
      expect(span.publicEpochBefore).toBe(j.cursor().epoch)
      expect(span.publicEpochAfter).toBe(j.cursor().epoch)
      expect(span.physicalEpochAfter).not.toBe(span.publicEpochAfter)
      expect(
        journalOwnSpansCoverSequence(
          c.spans,
          j.identity.sessionId,
          j.observationHandle(),
          startSeq,
          j.physicalCursor().sequence,
          j.cursor().epoch
        )
      ).toBe(true)
      const expectedCtx = handleCut(j)
      const readDbCut = () => dbCut(j)
      const ctxBarrier = await j.runLaneBarrier(g, expectedCtx, readDbCut, () => 'CTX_BARRIER_OK')
      expect(ctxBarrier).toBe('CTX_BARRIER_OK')
    } finally {
      for (const g of guards) j.closeLaneGuard(g)
      await closeQuietly(j)
    }
  }, 30_000)

  it('[real worker + throwing capture] invalidates provenance and guard when recordCommit throws, write resolves', async () => {
    const j = await openIsolatedJournal('obs-record-err')
    const guard = j.beginLaneGuard()
    try {
      const invalidations: string[] = []
      const capture: JournalCommitCapture = {
        laneToken: guard,
        beginWrite: () => undefined,
        recordCommit: () => {
          throw new Error('recordCommit observer failure')
        },
        invalidate: (reason) => {
          invalidations.push(reason)
          journal.invalidateLaneGuard(guard, reason)
        }
      }
      // Committed write still resolves; provenance fails closed via guard invalidation.
      await expect(appendOne(j, 'committed-despite-observer', capture)).resolves.toBeDefined()
      expect(invalidations).toContain('record_commit_observer_error')
      expect(j.laneGuardSnapshot(guard)?.valid).toBe(false)
      let admitted = false
      expect(
        await j.runLaneBarrier(guard, handleCut(j), () => dbCut(j), () => {
          admitted = true
          return 'NO'
        })
      ).toBeNull()
      expect(admitted).toBe(false)
    } finally {
      j.closeLaneGuard(guard)
      await closeQuietly(j)
    }
  }, 20_000)

  it('[real worker + throwing capture] invalidates guard and capture when beginWrite throws, write commits', async () => {
    const j = await openIsolatedJournal('obs-begin-err')
    const guard = j.beginLaneGuard()
    try {
      const invalidations: string[] = []
      const capture: JournalCommitCapture = {
        laneToken: guard,
        beginWrite: () => {
          throw new Error('beginWrite observer failure')
        },
        recordCommit: () => undefined,
        invalidate: (reason) => {
          invalidations.push(reason)
          journal.invalidateLaneGuard(guard, reason)
        }
      }
      await expect(appendOne(j, 'after-begin-err', capture)).resolves.toBeDefined()
      expect(invalidations).toContain('begin_write_observer_error')
      expect(j.laneGuardSnapshot(guard)?.valid).toBe(false)
      expect(await j.runLaneBarrier(guard, handleCut(j), () => dbCut(j), () => 'NO')).toBeNull()
    } finally {
      j.closeLaneGuard(guard)
      await closeQuietly(j)
    }
  }, 20_000)

  it('[synthetic writer-response mock] cursor-only commit notifies once, advances acknowledged; same cursor skips', async () => {
    // writer.write response is mocked below; lane admission, acknowledged adoption and listener dispatch are real.
    const j = await openIsolatedJournal('cursor-only')
    try {
      const seen: JournalWriterCommit[] = []
      const unobserve = j.observeCommits((commit) => seen.push(commit))
      try {
        const base = j.cursor()
        const cursorCommit: JournalWriterCommit = {
          cursor: { epoch: base.epoch, sequence: base.sequence + 1 },
          inputChanged: false,
          keys: [],
          items: [],
          inputKeys: [],
          effects: []
        }
        const firstSpy = vi.spyOn(JournalSqlOwner.prototype, 'write')
        firstSpy.mockImplementationOnce(async () => cursorCommit)
        await appendOne(j, 'synthetic-cursor-advance')
        // Adoption/publication runs once after commit; acknowledged advanced to the new cursor.
        expect(j.cursor()).toEqual(cursorCommit.cursor)
        expect(seen).toEqual([cursorCommit])

        // Identical cursor with no inputChanged and no items is NOT re-notified and does not rewind cursor.
        const sameCommit: JournalWriterCommit = {
          cursor: { ...cursorCommit.cursor },
          inputChanged: false,
          keys: [],
          items: [],
          inputKeys: [],
          effects: []
        }
        const secondSpy = vi.spyOn(JournalSqlOwner.prototype, 'write')
        secondSpy.mockImplementationOnce(async () => sameCommit)
        await appendOne(j, 'synthetic-same-cursor')
        expect(seen).toHaveLength(1)
        expect(j.cursor()).toEqual(cursorCommit.cursor)
      } finally {
        unobserve()
      }
    } finally {
      await closeQuietly(j)
    }
  }, 20_000)

  it('[real worker COMMIT + injected lost-ack on owner write] keeps acknowledged/spans unchanged and refuses stale barrier', async () => {
    const j = await openIsolatedJournal('lost-ack')
    const guard = j.beginLaneGuard()
    try {
      const seen: JournalWriterCommit[] = []
      const unobserve = j.observeCommits((commit) => seen.push(commit))
      const c = makeSpanCapture(j, guard)
      try {
        const ackBefore = j.cursor()
        const dbBefore = await j.reads.physicalCursor()
        const handleExpectedCut = handleCut(j)
        const realWrite = JournalSqlOwner.prototype.write
        vi.spyOn(JournalSqlOwner.prototype, 'write').mockImplementationOnce(async function (
          this: JournalSqlOwner,
          command
        ) {
          await realWrite.call(this, command)
          throw new JournalIndeterminateWriteError('a5 lost ack after real COMMIT')
        })

        await expect(appendOne(j, 'lost-ack-item', c.capture)).rejects.toBeInstanceOf(
          JournalIndeterminateWriteError
        )
        // Row COMMIT landed on worker SQLite while handle never adopted it and emitted no commit.
        const dbAfter = await j.reads.physicalCursor()
        expect(dbAfter.sequence).toBeGreaterThan(dbBefore.sequence)
        expect(j.cursor()).toEqual(ackBefore)
        expect(c.spans).toEqual([])
        expect(c.commits).toEqual([])
        expect(seen).toEqual([])
        expect(j.commitsInFlight).toBe(0)

        // Handle-acknowledged expectedCut is stale against actual DB readCut: barrier refuses before admitSync.
        let admitted = false
        expect(
          await j.runLaneBarrier(guard, handleExpectedCut, () => dbCut(j), () => {
            admitted = true
            return 'SHOULD_NOT_RUN'
          })
        ).toBeNull()
        expect(admitted).toBe(false)

        // Pre-commit failure: writer.write rejects without committing; DB physical cursor also unchanged.
        const ackMid = j.cursor()
        const dbMid = await j.reads.physicalCursor()
        const c2 = makeSpanCapture(j, guard)
        vi.spyOn(JournalSqlOwner.prototype, 'write').mockRejectedValueOnce(
          new Error('pre-commit failure before worker COMMIT')
        )
        await expect(appendOne(j, 'never-committed-item', c2.capture)).rejects.toThrow(
          'pre-commit failure before worker COMMIT'
        )
        expect((await j.reads.physicalCursor()).sequence).toBe(dbMid.sequence)
        expect(j.cursor()).toEqual(ackMid)
        expect(c2.spans).toEqual([])
        expect(j.commitsInFlight).toBe(0)
      } finally {
        unobserve()
      }
    } finally {
      j.closeLaneGuard(guard)
      await closeQuietly(j)
    }
  }, 30_000)

  it('[mocked writer.write rounds control-flow test] writeJournalAutomaticSubmission calls observer per round and routes throws to onCommitError', async () => {
    // Pure in-process control-flow test with stubbed writer.write responses; no worker or SQLite runs here.
    const makeCommit = (seq: number, kind: string): JournalWriterCommit => ({
      cursor: { epoch: 'auto-epoch', sequence: seq },
      inputChanged: false,
      keys: [],
      items: [],
      inputKeys: [],
      effects: [],
      value:
        kind === 'needs-custody'
          ? {
              kind: 'needs-custody',
              messageId: `m-${seq}`,
              fingerprint: `fp-${seq}`,
              source: { kind: 'agent', senders: [], orchestration: null }
            }
          : { kind: 'waiting' }
    })
    const command: JournalWriterCommand = {
      target: { sessionId: 'auto-unit-session', epoch: 'auto-epoch', ownerToken: 'auto-owner' },
      operation: { kind: 'automatic-submission', clientMessageId: 'auto-op-1', fence: 1 },
      savedAt: 1
    }

    // Healthy observer: 3 rounds (two needs-custody + final waiting) -> exactly 3 recordCommit calls, exact final commit returned.
    const commitsA = [
      makeCommit(1, 'needs-custody'),
      makeCommit(2, 'needs-custody'),
      makeCommit(3, 'waiting')
    ]
    const seenA: number[] = []
    const errorsA: unknown[] = []
    const writeA: JournalSqlOwner['write'] = async () => commitsA[seenA.length]!
    const resultA = await writeJournalAutomaticSubmission(
      { write: writeA },
      command,
      {},
      undefined,
      (commit) => seenA.push(commit.cursor.sequence),
      (error) => errorsA.push(error)
    )
    expect(seenA).toEqual([1, 2, 3])
    expect(errorsA).toEqual([])
    expect(resultA).toBe(commit3A(commitsA))

    // Throwing observer: error surfaced to onCommitError exactly for the throwing round; rounds still complete.
    const commitsB = [
      makeCommit(10, 'needs-custody'),
      makeCommit(11, 'needs-custody'),
      makeCommit(12, 'waiting')
    ]
    const seenB: number[] = []
    const errorsB: unknown[] = []
    const boom = new Error('multi-round observer boom')
    let bWrites = 0
    const writeB: JournalSqlOwner['write'] = async () => {
      bWrites += 1
      return commitsB[bWrites - 1]!
    }
    const resultB = await writeJournalAutomaticSubmission(
      { write: writeB },
      command,
      {},
      undefined,
      (commit) => {
        seenB.push(commit.cursor.sequence)
        if (commit.cursor.sequence === 10) throw boom
      },
      (error) => errorsB.push(error)
    )
    expect(bWrites).toBe(3)
    expect(seenB).toEqual([10, 11, 12])
    expect(errorsB).toEqual([boom])
    expect(resultB).toBe(commitsB[2])
  })

  it('[real host/ACP adapter + scripted transport] early input.isCurrent refusal has typed rejected outcome and measured frame deltas', async () => {
    const target = await rig.target()
    const countMethod = (method: string) =>
      rig.agentsList.reduce(
        (sum, a) => sum + a.frames.filter((f) => f.method === method).length,
        0
      )
    const snapFrames = () => ({
      prompts: rig.promptFrames().length,
      options: countMethod('session/set_config_option'),
      modes: countMethod('session/set_mode')
    })
    const body = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'adapter isCurrent probe' }]
    }

    // 1. Refused at entry (isCurrent false immediately): before option prep and before prompt open.
    const beforeEntry = snapFrames()
    const beforePromptWriteEntry = vi.fn()
    const onInputPreparationEntry = vi.fn()
    const entryOutcome = await rig.adapter.dispatch({
      sessionId: target.sessionId,
      clientMessageId: `is-current-entry-${randomUUID()}`,
      body,
      fence: target.runtimeFence,
      isCurrent: () => false,
      beforePromptWrite: beforePromptWriteEntry,
      onInputPreparation: onInputPreparationEntry
    })
    expect(entryOutcome.state).toBe('rejected')
    expect(beforePromptWriteEntry).not.toHaveBeenCalled()
    expect(onInputPreparationEntry).not.toHaveBeenCalled()
    // Prompt-frame zero here is observed TOGETHER with zero option/mode frames and zero prompt-open callbacks.
    expect(snapFrames()).toEqual(beforeEntry)
    expect(rig.adapter.controlBinding(target.sessionId)?.turnId ?? null).toBeNull()

    // 2. Passes first check then fails currentness during option preparation: never reaches beforePromptWrite.
    const beforeMid = snapFrames()
    const beforePromptWriteMid = vi.fn()
    let checks = 0
    const midOutcome = await rig.adapter.dispatch({
      sessionId: target.sessionId,
      clientMessageId: `is-current-mid-${randomUUID()}`,
      body,
      fence: target.runtimeFence,
      isCurrent: () => {
        checks += 1
        return checks === 1
      },
      beforePromptWrite: beforePromptWriteMid
    })
    expect(midOutcome.state).toBe('rejected')
    expect(checks).toBeGreaterThanOrEqual(2)
    expect(beforePromptWriteMid).not.toHaveBeenCalled()
    // No executionOptions supplied on this input: option/mode delta is 0 by input shape, asserted explicitly.
    expect(snapFrames()).toEqual(beforeMid)
    expect(rig.adapter.controlBinding(target.sessionId)?.canFollowUp).toBe(true)

    // 3. Positive control: current adapter dispatch reaches beforePromptWrite once and sends one prompt frame.
    const beforePrompts = rig.promptFrames().length
    const beforePromptWriteOk = vi.fn()
    const okOutcome = await rig.adapter.dispatch({
      sessionId: target.sessionId,
      clientMessageId: `is-current-ok-${randomUUID()}`,
      body,
      fence: target.runtimeFence,
      isCurrent: () => true,
      beforePromptWrite: beforePromptWriteOk
    })
    expect(okOutcome.state).toBe('admitted')
    expect(beforePromptWriteOk).toHaveBeenCalledTimes(1)
    expect(rig.promptFrames()).toHaveLength(beforePrompts + 1)
    await rig.answerOldestUnansweredPrompt('end_turn')
    await eventually(async () => {
      if (rig.adapter.controlBinding(target.sessionId)?.canFollowUp !== true) {
        throw new Error('adapter session not idle after positive control prompt')
      }
    })
  }, 30_000)

  it('[real adapter + real withheld model option write] rechecks currentness after acpControlsSettled before deferred flush', async () => {
    const target = await rig.target()
    const session = rig.session()
    if (!session) throw new Error('expected live host session')
    const agent = rig.currentScriptedAgent()
    const realReply = agent.reply.bind(agent)
    const heldOptionReplies: { frame: FakeFrame; result: unknown }[] = []
    const configOptionFrames = () =>
      rig.agentsList.reduce(
        (sum, a) => sum + a.frames.filter((f) => f.method === 'session/set_config_option').length,
        0
      )
    const modeFrames = () =>
      rig.agentsList.reduce(
        (sum, a) => sum + a.frames.filter((f) => f.method === 'session/set_mode').length,
        0
      )
    const frameCounts = () => ({
      prompts: rig.promptFrames().length,
      optionConfigs: configOptionFrames(),
      modes: modeFrames(),
      cancels: rig.cancelFrames().length
    })

    // Grok spec on this fixture has permissionModeConfig undefined: deferred permission selector map is
    // unused. This race gates on a REAL model option control write tracked in session.options.unsettled,
    // so acpControlsSettled genuinely waits before flushDeferredAcpPermissionMode and prompt dispatch.
    const replySpy = vi.spyOn(agent, 'reply').mockImplementation((frame, result) => {
      if (
        frame.method === 'session/set_config_option' &&
        (frame.params as { configId?: string } | undefined)?.configId === 'model'
      ) {
        heldOptionReplies.push({ frame, result })
        return
      }
      realReply(frame, result)
    })

    let optionWriteSettled: Promise<string> | undefined
    try {
      const optionWrite = rig.adapter.setOption({
        sessionId: target.sessionId,
        fence: target.runtimeFence,
        key: 'model',
        value: 'grok-4.6'
      })
      optionWriteSettled = optionWrite.then(() => 'resolved', () => 'settled-after-error')
      await vi.waitFor(
        () => {
          if (heldOptionReplies.length !== 1) {
            throw new Error('model option write request has not reached withheld reply point')
          }
        },
        { timeout: 10_000, interval: 20 }
      )

      const gateFrames = frameCounts()
      let currentFlag = true
      let isCurrentCalls = 0
      let dispatchDone = false
      const beforePromptWriteRace = vi.fn()
      const body = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'race currentness across controls settle' }]
      }
      const dispatchP = rig.adapter
        .dispatch({
          sessionId: target.sessionId,
          clientMessageId: `controls-settle-race-${randomUUID()}`,
          body,
          fence: target.runtimeFence,
          isCurrent: () => {
            isCurrentCalls += 1
            return currentFlag
          },
          beforePromptWrite: beforePromptWriteRace
        })
        .then((outcome) => {
          dispatchDone = true
          return outcome
        })

      // While the real model option write is unanswered, dispatch must not reach prompt open.
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(dispatchDone).toBe(false)
      expect(beforePromptWriteRace).not.toHaveBeenCalled()
      expect(frameCounts()).toEqual(gateFrames)
      // Entry check (1) and post-prepareAcpMessageOptions check (2) have run; parked in acpControlsSettled.
      expect(isCurrentCalls).toBe(2)

      // Flip currentness before acpControlsSettled resolves, then release the real option write response.
      currentFlag = false
      for (const held of heldOptionReplies.splice(0)) {
        realReply(held.frame, held.result)
      }

      const outcome = await dispatchP
      expect(outcome.state).toBe('rejected')
      // Post-settle recheck consulted input.isCurrent once (call 3) and returned before flush/prompt commit.
      expect(isCurrentCalls).toBe(3)
      expect(beforePromptWriteRace).not.toHaveBeenCalled()
      // Measured provider counters (prompt, set_config_option, set_mode, cancel) all unchanged after gate.
      expect(frameCounts()).toEqual(gateFrames)
      expect(rig.adapter.controlBinding(target.sessionId)?.canFollowUp).toBe(true)
    } finally {
      for (const held of heldOptionReplies.splice(0)) {
        try {
          realReply(held.frame, held.result)
        } catch {
          // Releasing best-effort during cleanup.
        }
      }
      replySpy.mockRestore()
      if (optionWriteSettled) {
        await optionWriteSettled
      }
    }

    // Positive ordinary unbound currentness control (input.isCurrent omitted): live idle session still admits
    // after controls have settled and emits exactly one new prompt frame.
    const promptsBeforeUnbound = rig.promptFrames().length
    const unboundOutcome = await rig.adapter.dispatch({
      sessionId: target.sessionId,
      clientMessageId: `ordinary-unbound-after-settle-${randomUUID()}`,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'ordinary unbound positive control after settle' }]
      },
      fence: target.runtimeFence
    })
    expect(unboundOutcome.state).toBe('admitted')
    expect(rig.promptFrames()).toHaveLength(promptsBeforeUnbound + 1)
    await rig.answerOldestUnansweredPrompt('end_turn')
    await vi.waitFor(
      async () => {
        const binding = rig.adapter.controlBinding(target.sessionId)
        if (binding?.canFollowUp !== true) throw new Error('session not idle after unbound control')
      },
      { timeout: 10_000, interval: 20 }
    )
  }, 30_000)

  it('[real unbound host path] preserves unbound legacy host send delivery as positive control', async () => {
    const beforePrompts = rig.promptFrames().length
    const sent = rig.rig.send('unbound legacy path positive control')
    await sent.result
    await eventually(async () => {
      if (rig.promptFrames().length < beforePrompts + 1) {
        throw new Error('unbound legacy send prompt frame not yet written')
      }
    })
    await rig.answerOldestUnansweredPrompt('end_turn')
  }, 30_000)
})

function commit3A(commits: JournalWriterCommit[]): JournalWriterCommit {
  return commits[2]!
}
