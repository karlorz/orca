import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { z } from 'zod'
import {
  AgentSessionControlReceiptSchema,
  type AgentSessionControlReceipt,
  type AgentSessionControlTarget
} from '../../../shared/agent-session-bound-control'
import { canonicalAgentSessionDigest } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionOperationOutcome } from '../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionSendResult
} from '../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionMutationContext } from './operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from './host/structured-agent-session-host-types'
import type { StructuredAgentSessionSendSettlement } from './delivery/structured-agent-session-send-settlement'

const StoredReceipt = lazyZodSchema(() =>
  z.strictObject({
    receipt: AgentSessionControlReceiptSchema,
    cancelled: z.boolean().optional()
  })
)

export function recordedBoundControlReceipt(outcome: AgentSessionOperationOutcome) {
  if (outcome.status !== 'succeeded') {
    return null
  }
  const read = StoredReceipt.safeParse(outcome.boundControl)
  return read.success ? read.data : null
}

/**
 * Read-only correlated replay lookup. The row and its optional boundControl payload must match the
 * caller, session, operation id, host fingerprint and exact target; malformed payloads return null so
 * replay answers conservatively (resultLost) with zero new effect and never drops or reruns the row.
 */
export function recordedBoundControlFromStore(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  envelope: AgentSessionMutationEnvelope,
  hostFingerprint: string,
  target: AgentSessionControlTarget,
  operationIdScope?: 'global'
): { receipt: AgentSessionControlReceipt; cancelled?: boolean } | null {
  const row = context.deps.store.evaluateMutationOperation({
    callerKey: caller.callerKey,
    envelope: { ...envelope, payloadFingerprint: hostFingerprint },
    hostFingerprint,
    now: context.now(),
    ...(operationIdScope ? { operationIdScope } : {})
  })
  if (!row || row.decision.decision !== 'replay') {
    return null
  }
  const record = row.decision.row
  if (
    record.callerKey !== caller.callerKey ||
    record.operationId !== envelope.clientOperationId ||
    record.fingerprint !== hostFingerprint ||
    record.outcome.status !== 'succeeded' ||
    record.outcome.sessionId !== envelope.sessionId
  ) {
    return null
  }
  const saved = recordedBoundControlReceipt(record.outcome)
  if (
    !saved ||
    saved.receipt.clientOperationId !== envelope.clientOperationId ||
    canonicalAgentSessionDigest(saved.receipt.target) !==
      canonicalAgentSessionDigest(target)
  ) {
    return null
  }
  return saved
}

export function boundControlReceipt(
  target: AgentSessionControlTarget,
  clientOperationId: string,
  state: AgentSessionControlReceipt['state']
): AgentSessionControlReceipt {
  return { target, clientOperationId, state }
}

function boundControlReceiptFromResult(
  value: AgentSessionSendResult | AgentSessionCancelResult
): AgentSessionControlReceipt | undefined {
  const parsed = AgentSessionControlReceiptSchema.safeParse(
    'controlReceipt' in value ? value.controlReceipt : undefined
  )
  return parsed.success ? parsed.data : undefined
}

async function persistBoundControlOutcome(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  envelope: AgentSessionMutationEnvelope,
  value: { controlReceipt: AgentSessionControlReceipt; cancelled?: boolean }
): Promise<void> {
  await context.deps.store.recordOperationOutcome({
    callerKey: caller.callerKey,
    operationId: envelope.clientOperationId,
    outcome: {
      status: 'succeeded',
      sessionId: envelope.sessionId,
      boundControl: {
        receipt: value.controlReceipt,
        ...('cancelled' in value ? { cancelled: value.cancelled } : {})
      }
    }
  })
}

export async function observeBoundControlReceipt<
  T extends AgentSessionSendResult | AgentSessionCancelResult
>(
  context: StructuredAgentSessionMutationContext,
  waitForSendSettlement: StructuredAgentSessionSendSettlement['wait'],
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    expectedControlTarget: AgentSessionControlTarget
  },
  result: AgentSessionMutationResult<T>,
  stop: boolean,
  hostFingerprint: string
): Promise<AgentSessionMutationResult<T>> {
  if (!result.ok || result.replayed) {
    return result
  }
  const receipt = boundControlReceiptFromResult(result.value)
  if (!receipt) {
    return result
  }
  const { envelope, expectedControlTarget: target } = params
  const operationIdScope = 'global' as const
  const priorRow = () =>
    context.deps.store.evaluateMutationOperation({
      callerKey: caller.callerKey,
      envelope: { ...envelope, payloadFingerprint: hostFingerprint },
      hostFingerprint,
      now: context.now(),
      ...(operationIdScope ? { operationIdScope } : {})
    })
  const priorSaved = () => {
    const row = priorRow()
    if (!row || row.decision.decision !== 'replay') {
      return null
    }
    const saved = recordedBoundControlReceipt(row.decision.row.outcome)
    if (
      !saved ||
      saved.receipt.clientOperationId !== envelope.clientOperationId ||
      canonicalAgentSessionDigest(saved.receipt.target) !==
        canonicalAgentSessionDigest(target)
    ) {
      return null
    }
    return saved
  }
  if (receipt.state !== 'accepted' && receipt.state !== 'stopAccepted') {
    const prior = priorSaved()?.receipt
    const finalReceipt =
      prior && prior.state !== 'accepted' && prior.state !== 'stopAccepted' ? prior : receipt
    await persistBoundControlOutcome(context, caller, envelope, {
      controlReceipt: finalReceipt,
      ...('cancelled' in result.value ? { cancelled: result.value.cancelled } : {})
    })
    const value = { ...result.value, controlReceipt: finalReceipt }
    return { ...result, value }
  }
  let state: AgentSessionControlReceipt['state'] = receipt.state
  let submission
  if (stop) {
    const deadline = Date.now() + 5000
    do {
      const session = context.sessions.get(envelope.sessionId)
      const ended = session?.lastEndedChild
      const matchingExit =
        ended?.generation === target.acquisitionGeneration &&
        ended.fence === target.runtimeFence &&
        ended.rootGone
      let matchingEnd = false
      await session?.journal.reads.visitItems({ kinds: ['turn'] }, (_itemId, _sequence, body) => {
        const turn = readAgentJournalTurn(body)
        if (
          turn?.turnId === target.turnId &&
          turn.state !== 'running' &&
          turn.state !== 'unverifiable'
        ) {
          matchingEnd = true
        }
      })
      if (matchingExit || matchingEnd) {
        state = 'stopped'
        break
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 20))
    } while (Date.now() < deadline)
  } else {
    const settled = await waitForSendSettlement(envelope.sessionId, envelope.clientOperationId, {
      until: 'answered',
      budgetMs: 5000
    })
    submission = settled && 'submission' in settled.value ? settled.value.submission : undefined
    if (submission?.dispatchState === 'accepted') {
      state = 'delivered'
    }
    if (submission?.dispatchState === 'unknown' || submission?.dispatchState === 'rejected') {
      state = 'unconfirmed'
    }
  }
  // Acceptance is durable; a bounded observation never schedules another effect.
  if (state === 'stopAccepted') {
    state = 'unconfirmed'
  }
  const prior = priorSaved()?.receipt
  const controlReceipt =
    prior && prior.state !== 'accepted' && prior.state !== 'stopAccepted'
      ? prior
      : { ...receipt, state }
  await persistBoundControlOutcome(context, caller, envelope, {
    ...result.value,
    controlReceipt
  })
  const value = { ...result.value, ...(submission ? { submission } : {}), controlReceipt }
  return {
    ...result,
    value
  }
}
