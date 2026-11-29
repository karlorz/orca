import type { AgentSessionControlTarget } from '../../../shared/agent-session-bound-control'
import type { StructuredConversationCommandController } from './operations/structured-conversation-command-controller'
import type { StructuredAgentSessionMutationContext } from './operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionSendSettlement } from './delivery/structured-agent-session-send-settlement'
import type { StructuredAgentSessionCaller } from './host/structured-agent-session-host-types'
import type { structuredAgentSessionMutationDelegates } from './host/structured-agent-session-host-mutation-wiring'
import { StructuredAgentSessionBoundControls } from './structured-agent-session-bound-controls'

export function wireStructuredAgentSessionBoundControls(
  context: () => StructuredAgentSessionMutationContext,
  waitForSendSettlement: StructuredAgentSessionSendSettlement['wait'],
  legacySend: StructuredConversationCommandController['send'],
  legacyCancel: ReturnType<typeof structuredAgentSessionMutationDelegates>['cancel']
) {
  const controls = new StructuredAgentSessionBoundControls(context, waitForSendSettlement)
  return {
    controlTarget: controls.targets.resolve,
    send: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof legacySend>[1] & {
        expectedControlTarget?: AgentSessionControlTarget
      }
    ) =>
      params.expectedControlTarget
        ? controls.send(caller, { ...params, expectedControlTarget: params.expectedControlTarget })
        : legacySend(caller, params),
    cancel: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof legacyCancel>[1] & {
        expectedControlTarget?: AgentSessionControlTarget
      }
    ) =>
      params.expectedControlTarget
        ? controls.cancel(caller, {
            ...params,
            expectedControlTarget: params.expectedControlTarget
          })
        : legacyCancel(caller, params)
  }
}
