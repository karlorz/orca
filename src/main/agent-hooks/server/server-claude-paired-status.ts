import type { IncomingAgentHookEvent, EnrichedAgentHookEventPayload } from './server-types'
import { pairedClaudeNonAgentWork } from './server-claude-status-rules'
export function withPairedClaudeNonAgentWork(
  previous: EnrichedAgentHookEventPayload | undefined,
  effectivePayload: IncomingAgentHookEvent
): IncomingAgentHookEvent {
  // Preserve terminal joins only within one host; settlement lists vouch only for this transition.
  const {
    claudeRunningNonAgentTask: _unpaired,
    claudeSettledRequests: _settled,
    ...unpairedPayload
  } = effectivePayload
  const runningNonAgentTask = pairedClaudeNonAgentWork(previous, effectivePayload)
  return runningNonAgentTask === undefined
    ? unpairedPayload
    : { ...unpairedPayload, claudeRunningNonAgentTask: runningNonAgentTask }
}
