import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope
} from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { agentSessionMutationAdmitsNow } from './structured-agent-session-mutation-admits-now'

/** Abort unnamed Stop’s startup waits immediately; named stale turns must leave newer starts alone. */
export function abortProviderWaitForStop(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  envelope: AgentSessionMutationEnvelope,
  plan: MutationPlan<AgentSessionCancelResult>
): { reached: boolean; handedOver: boolean } | null {
  const { store } = context.deps
  if (
    !agentSessionMutationAdmitsNow({
      store,
      callerKey: caller.callerKey,
      envelope,
      plan,
      now: context.now
    })
  ) {
    return null
  }
  return context.acquireAborts.abort(envelope.sessionId, 'stopped while starting')
}
