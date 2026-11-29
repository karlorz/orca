import type { RemoteAgentStatusEnvelope } from './server-remote-envelope-normalization'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import { boundedAutomationAssistantResult } from '../../../shared/automation-assistant-result'
export function remoteAutomationAssistantResult(
  envelope: RemoteAgentStatusEnvelope,
  source: AgentHookSource | undefined,
  promptId: string | undefined,
  payload: AgentStatusPayload
) {
  return envelope.isReplay !== true &&
    source === 'grok' &&
    promptId &&
    (payload.mainAgent?.state ?? payload.state) === 'done'
    ? boundedAutomationAssistantResult(envelope.automationAssistantResult)
    : undefined
}
