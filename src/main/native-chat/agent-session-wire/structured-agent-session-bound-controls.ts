import { refuse } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AgentSessionControlReceipt,
  AgentSessionControlTarget
} from '../../../shared/agent-session-bound-control'
import {
  agentSessionFingerprintConflict,
  computeAgentSessionPayloadFingerprint
} from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  agentSessionSendBodyFingerprint,
  agentSessionMessagePayload
} from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { USER_MESSAGE_SOURCE } from '../../../shared/agent-session/journal/agent-session-message-source'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionSendResult
} from '../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './operations/structured-agent-session-mutation-context'
import { refuseAgentSessionMutation } from './operations/structured-agent-session-mutation-refusals'
import { agentSessionOperationOutcomeUnknown } from './operations/structured-agent-session-replay-outcome'
import { StructuredAgentSessionControlTargets } from './structured-agent-session-control-target'
import type { StructuredAgentSessionCaller } from './host/structured-agent-session-host-types'
import { openForWrite } from './operations/structured-agent-session-send-preparation'
import { performSend } from './operations/structured-agent-session-turns'
import { beginSubmissionHandover } from './delivery/structured-agent-session-handover'
import { StructuredAgentSessionInputNotAdmitted } from './delivery/structured-agent-session-input-admission'
import { liveInputNotDelivered } from './providers/structured-agent-session-dispatch-input'
import {
  mutateWithChatStop,
  type ChatStopSurface
} from './operations/structured-agent-session-chat-stop'
import { STOP_COMMAND_RECEIPT } from './operations/structured-agent-session-stop-acceptance'
import type { StructuredAgentSessionSendSettlement } from './delivery/structured-agent-session-send-settlement'
import {
  observeBoundControlReceipt,
  boundControlReceipt,
  recordedBoundControlFromStore
} from './structured-agent-session-bound-control-receipts'

type BoundParams = {
  envelope: AgentSessionMutationEnvelope
  expectedControlTarget: AgentSessionControlTarget
}

export class StructuredAgentSessionBoundControls {
  readonly targets: StructuredAgentSessionControlTargets
  constructor(
    private readonly context: () => StructuredAgentSessionMutationContext,
    private readonly waitForSendSettlement: StructuredAgentSessionSendSettlement['wait']
  ) {
    this.targets = new StructuredAgentSessionControlTargets(context)
  }

  private async validate(params: BoundParams, followUp: boolean) {
    return params.envelope.sessionId !== params.expectedControlTarget.sessionId ||
      params.envelope.expectedRuntimeFence !== params.expectedControlTarget.runtimeFence
      ? refuse(
          'agent_session_operation_invalid',
          { reason: 'requestMalformed' },
          'Envelope and control target must name the same session and fence.'
        )
      : this.targets.validate(params.expectedControlTarget, followUp)
  }

  send = async (
    caller: StructuredAgentSessionCaller,
    params: BoundParams & {
      body: AgentJournalMessageItem
      delivery?: 'queue-if-active'
      retryUnknown?: true
      options?: unknown
      selection?: unknown
      optionsAgent?: string
      targetSelection?: unknown
      usageLimitContinuationOfTurnItemId?: string
      usageLimitContinuation?: unknown
    }
  ): Promise<AgentSessionMutationResult<AgentSessionSendResult>> => {
    const { envelope, expectedControlTarget: target, body } = params
    // Refuse every unsupported optional send behavior field before ledger, journal, receipt or provider
    // admission so a rejected new request leaves zero durable or provider effects and never aliases replay.
    if (
      params.options !== undefined ||
      params.selection !== undefined ||
      params.optionsAgent !== undefined ||
      params.targetSelection !== undefined ||
      params.usageLimitContinuationOfTurnItemId !== undefined ||
      params.usageLimitContinuation !== undefined ||
      params.delivery !== undefined ||
      params.retryUnknown !== undefined ||
      body.command !== undefined ||
      body.role !== 'user'
    ) {
      return refuseAgentSessionMutation(
        refuse(
          'agent_session_operation_invalid',
          { reason: 'requestMalformed' },
          'A strict bound follow-up accepts only a plain user body, envelope and expectedControlTarget.'
        )
      )
    }
    const context = this.context()
    const receipt = (state: AgentSessionControlReceipt['state']) =>
      boundControlReceipt(target, envelope.clientOperationId, state)
    const accepted = receipt('accepted')
    const fields = { body: agentSessionMessagePayload(body), expectedControlTarget: target }
    const hostFingerprint = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.send',
      sessionId: envelope.sessionId,
      fields
    })
    const outcome = await mutateStructuredAgentSession<AgentSessionSendResult>(
      context,
      caller,
      envelope,
      {
        method: 'agentSession.send',
        operationIdScope: 'global',
        fields,
        settlesWithWrite: true,
        successReceipt: () =>
          context.deps.store.operationOutcomeReceipt({
            callerKey: caller.callerKey,
            operationId: envelope.clientOperationId,
            outcome: {
              status: 'succeeded',
              sessionId: envelope.sessionId,
              boundControl: { receipt: accepted }
            }
          }),
        run: async (ctx) => {
          const refusal = await this.validate(params, true)
          if (refusal) {
            return { ok: false, refusal }
          }
          const sent = await performSend(ctx, {
            clientMessageId: envelope.clientOperationId,
            payloadFingerprint: agentSessionSendBodyFingerprint(envelope.sessionId, body),
            body,
            origin: 'client',
            source: USER_MESSAGE_SOURCE,
            directHandover: true
          })
          if (!sent.ok || !('submission' in sent.value)) {
            return sent
          }
          // Held safe partial (Chief msg_a764d4eca087): admitted seams cannot prove every journal
          // progress step inside handover.run and adapter event ingestion is attributable to this
          // operation from returned coordinates. Refuse inside adapter commit before prompt write with
          // typed unwritten rejection (never unknown, never redelivered, zero provider prompt frames).
          const beforePromptWrite = () => {
            throw new StructuredAgentSessionInputNotAdmitted(liveInputNotDelivered())
          }
          const pending = await beginSubmissionHandover(
            {
              ...ctx,
              acquireAborts: context.acquireAborts,
              deliveryOrder: context.deliveryOrder,
              record: () => context.deps.store.getRecord(ctx.sessionId),
              childWork: () => context.readChildWork(ctx.sessionId),
              childWorkOpen: () => context.childWorkOpen(ctx.sessionId),
              beforePromptWrite
            },
            sent.value.submission,
            () =>
              context.sessions.get(target.sessionId)?.child?.generation ===
              target.acquisitionGeneration,
            () => true
          )
          if (pending) {
            await pending.run(async (resolve) => resolve())
          }
          // Receipt schema has no 'rejected' state; pair conservative 'unconfirmed' receipt with the
          // actual settled journal submission (dispatchState 'rejected', neverReachedAgent) and persist it.
          const settledSubmission =
            (await ctx.journal.reads.submission(envelope.clientOperationId)) ?? sent.value.submission
          const handoverReceiptState: AgentSessionControlReceipt['state'] =
            settledSubmission.dispatchState === 'rejected' ||
            settledSubmission.dispatchState === 'unknown'
              ? 'unconfirmed'
              : settledSubmission.dispatchState === 'accepted'
                ? 'delivered'
                : 'accepted'
          const value = {
            ...sent.value,
            submission: settledSubmission,
            controlReceipt: receipt(handoverReceiptState)
          }
          return { ok: true as const, value }
        },
        replay: async (ctx, _prior) => {
          const saved = recordedBoundControlFromStore(
            context,
            caller,
            envelope,
            hostFingerprint,
            target,
            'global'
          )
          const submission = await ctx.journal.reads.submission(envelope.clientOperationId)
          if (!saved || !submission) {
            return null
          }
          const value = {
            clientMessageId: envelope.clientOperationId,
            submission,
            controlReceipt: saved.receipt
          }
          return value
        }
      },
      async (mode) =>
        mode === 'replay' ? openForWrite(context, envelope)() : this.prepare(params, true)
    )
    return observeBoundControlReceipt(
      context,
      this.waitForSendSettlement,
      caller,
      params,
      outcome,
      false,
      hostFingerprint
    )
  }

  cancel = async (
    caller: StructuredAgentSessionCaller,
    params: BoundParams & {
      turnId?: string
      scope?: 'background-tasks'
      commandsOnly?: true
      taskId?: string
      prompt?: { itemId: string; expectedRevision: number }
      surface?: ChatStopSurface
    }
  ): Promise<AgentSessionMutationResult<AgentSessionCancelResult>> => {
    const context = this.context()
    const { envelope, expectedControlTarget: target } = params
    if (
      envelope.sessionId !== target.sessionId ||
      envelope.expectedRuntimeFence !== target.runtimeFence ||
      params.scope !== undefined ||
      params.commandsOnly !== undefined ||
      params.taskId !== undefined ||
      params.prompt !== undefined ||
      (params.turnId ?? null) !== target.turnId
    ) {
      return refuseAgentSessionMutation(
        refuse(
          'agent_session_operation_invalid',
          { reason: 'requestMalformed' },
          'A strict bound Stop names only its exact turn, session and fence without scope, task or prompt.'
        )
      )
    }
    const fields = {
      ...(params.turnId === undefined ? {} : { turnId: params.turnId }),
      expectedControlTarget: target
    }
    const hostFingerprint = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.cancel',
      sessionId: envelope.sessionId,
      fields
    })
    const fingerprintConflict = agentSessionFingerprintConflict(envelope, hostFingerprint)
    if (fingerprintConflict) {
      return refuseAgentSessionMutation(fingerprintConflict)
    }
    const receipt = (state: AgentSessionControlReceipt['state']) =>
      boundControlReceipt(target, envelope.clientOperationId, state)

    if (target.turnId !== null) {
      // Held safe partial (Chief msg_a764d4eca087): first-run active bound Stop never enters
      // mutateWithChatStop or any mutation/receipt acceptance. Only read-only correlated replay of an
      // already-recorded exact outcome is answered; missing/unreadable results never rerun or write rows.
      const saved = recordedBoundControlFromStore(
        context,
        caller,
        envelope,
        hostFingerprint,
        target,
        'global'
      )
      if (saved && saved.cancelled !== undefined) {
        const record = context.deps.store.getRecord(envelope.sessionId)
        const sessionJournal = context.sessions.get(envelope.sessionId)?.journal
        if (record && sessionJournal) {
          const cursor = await sessionJournal.reads.cursor()
          const value = {
            ...(params.turnId !== undefined ? { turnId: params.turnId } : {}),
            cancelled: saved.cancelled,
            controlReceipt: saved.receipt
          }
          return {
            ok: true as const,
            replayed: true,
            fence: record.lease.runtimeFence,
            cursor,
            value
          }
        }
      }
      const evaluated = context.deps.store.evaluateMutationOperation({
        callerKey: caller.callerKey,
        envelope: { ...envelope, payloadFingerprint: hostFingerprint },
        hostFingerprint,
        now: context.now(),
        operationIdScope: 'global'
      })
      if (evaluated && evaluated.decision.decision !== 'admit') {
        return refuseAgentSessionMutation(
          agentSessionOperationOutcomeUnknown(envelope.clientOperationId)
        )
      }
      return refuseAgentSessionMutation(
        refuse(
          'agent_session_operation_invalid',
          { reason: 'requestMalformed' },
          'Active-turn bound Stop is not admitted without atomic expected-cut Stop acceptance.'
        )
      )
    }

    // Idle target (turnId === null): verified notRunning answer only; stop() is never invoked.
    const result = await mutateWithChatStop<AgentSessionCancelResult>(
      context,
      caller,
      { envelope, surface: params.surface ?? {} },
      {
        method: 'agentSession.cancel',
        operationIdScope: 'global',
        conversationWrite: true,
        commandReceipt: STOP_COMMAND_RECEIPT,
        fields,
        run: async () => ({
          ok: false as const,
          refusal: refuse(
            'agent_session_operation_invalid',
            { reason: 'requestMalformed' },
            'Bound Stop requires the conversation-stop runner.'
          )
        }),
        replay: (_ctx, _prior) => {
          const saved = recordedBoundControlFromStore(
            context,
            caller,
            envelope,
            hostFingerprint,
            target,
            'global'
          )
          if (!saved || saved.cancelled === undefined) {
            return null
          }
          const value = {
            cancelled: saved.cancelled,
            controlReceipt: saved.receipt
          }
          return value
        }
      },
      async (_ctx, _stop) => {
        const refusal = await this.validate(params, false)
        if (refusal) {
          return { ok: false, refusal }
        }
        const value = { cancelled: false, controlReceipt: receipt('notRunning') }
        return { ok: true as const, value }
      }
    )
    return observeBoundControlReceipt(
      context,
      this.waitForSendSettlement,
      caller,
      params,
      result,
      true,
      hostFingerprint
    )
  }

  private async prepare(params: BoundParams, followUp: boolean) {
    const refusal = await this.validate(params, followUp)
    return refusal ? { ok: false as const, refusal } : { ok: true as const }
  }
}
