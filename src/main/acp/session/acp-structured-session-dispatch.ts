import type {
  AgentSessionDispatchOutcome as DispatchOutcome,
  StructuredAgentSessionAdapter as SessionAdapter,
  StructuredAgentSessionSetOptionInput as SetOptionInput
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { admitAcpDispatch, rejectedAcpDispatch } from '../turns/acp-dispatch-rejection'
import type { AcpStructuredSession } from './acp-structured-session-contract'
import { applyAcpMessageOptions, mailModelCommand } from '../turns/acp-message-execution-options'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import * as perm from '../options/acp-deferred-permission-mode'
import {
  acpControlsSettled,
  type AcpOptionWriteBound
} from '../options/acp-session-option-write'
import { withAcpModelFallback } from '../turns/acp-model-command'
import type { AcpStructuredChild } from './children/acp-structured-child'

export type AcpStructuredSessionDispatchDeps = {
  sessionOf: (sessionId: string) => AcpStructuredChild | undefined
  writeBound: (
    session: AcpStructuredSession,
    signal?: AbortSignal
  ) => AcpOptionWriteBound
  setOption: (input: SetOptionInput) => ReturnType<SessionAdapter['setOption']>
  claimStaleModelRecycle: (sessionId: string, clientMessageId: string) => boolean
  now: () => number
}

export async function dispatchAcpStructuredSession(
  session: AcpStructuredSession,
  input: Parameters<SessionAdapter['dispatch']>[0],
  mail: boolean,
  deps: AcpStructuredSessionDispatchDeps
): Promise<DispatchOutcome> {
  const prompt = await acpDispatchPrompt(input.body, session)
  if (!Array.isArray(prompt)) {
    return { state: 'rejected', ...prompt }
  }
  const { sessionId, fence, signal } = input
  const isCurrent = () =>
    deps.sessionOf(sessionId) === session &&
    session.journalClosed === null &&
    (!session.closeRequested || session.turns.steerCancel.is('recycling'))
  if (!isCurrent()) {
    return rejectedAcpDispatch(session)
  }
  signal?.throwIfAborted()
  input.onInputPreparation?.()
  return withAcpModelFallback(session, deps.writeBound(session, signal), async (fallback) => {
    const optionsApplied = await applyAcpMessageOptions(
      session,
      input.executionOptions,
      (key, value) => deps.setOption({ sessionId, fence, key, value, signal }),
      () => isCurrent() && !session.closeRequested,
      signal,
      mailModelCommand(fallback.command, mail && session.turns.steersMail, session.turns),
      input.admitFreshInput
        ? () => deps.claimStaleModelRecycle(sessionId, input.clientMessageId)
        : undefined
    )
    if (!optionsApplied) {
      return rejectedAcpDispatch(session)
    }
    if (!session.turns.steerCancel.is('recycling')) {
      await acpControlsSettled(session, signal)
      await perm.flushDeferredAcpPermissionMode(session, deps.writeBound(session, signal))
    }
    input.signal?.throwIfAborted()
    await input.beforeDispatch?.()
    input.signal?.throwIfAborted()
    if (deps.sessionOf(input.sessionId) !== session || session.journalClosed !== null) {
      return rejectedAcpDispatch(session)
    }
    const commit = fallback.admitting(() =>
      session.turns.dispatch(
        {
          clientMessageId: input.clientMessageId,
          prompt,
          beforePromptWrite: input.beforePromptWrite,
          requestedAt: input.requestedAt ?? deps.now()
        },
        mail ? 'mail' : input.body.from === undefined ? 'steer' : 'cancel'
      )
    )
    return admitAcpDispatch(session, input.admitFreshInput, isCurrent, commit, signal)
  })
}
