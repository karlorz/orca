import { resolveAgentStatusIdentity } from '../agent-status/identity/agent-status-identity'
import { sameAgentStatusTerminalOwner } from '../agent-status/identity/agent-status-terminal-owner'
import type { AgentProcessIdentity } from '../agent-status/process/agent-process-presence'
import type { AgentHookSource } from './transport/agent-hook-relay'
import type { AgentHookEventPayload } from './listener-event'

export function isHookFromInheritedAgent(
  previous: AgentHookEventPayload | undefined,
  source: AgentHookSource,
  worktreeId: string | undefined,
  incoming?: { process?: AgentProcessIdentity; session?: string }
): boolean {
  const receivedAt =
    previous && 'receivedAt' in previous && typeof previous.receivedAt === 'number'
      ? previous.receivedAt
      : previous?.hostEvidenceObservedAt
  return Boolean(
    previous &&
    receivedAt !== undefined &&
    sameAgentStatusTerminalOwner(
      { connectionId: previous.connectionId ?? null, worktreeId: previous.worktreeId },
      { connectionId: null, worktreeId }
    ) &&
    resolveAgentStatusIdentity({
      existing: {
        agentType: previous.payload.agentType,
        state: previous.payload.state,
        updatedAt: receivedAt,
        restoredUnconfirmed: previous.restoredUnconfirmed,
        agentPresence: previous.providerSessionOnly ? undefined : previous.agentPresence
      },
      incoming: source,
      incomingProcess: incoming?.process,
      incomingSession: incoming?.session,
      now: Date.now()
    }).inheritedFromActivePane
  )
}
