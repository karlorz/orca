import { AGENT_SESSION_BOUND_CONTROL_CAPABILITY } from '../../../../shared/agent-session-bound-control'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { RpcContext } from '../core'
import { requireStructuredCapability } from './structured-sessions/creation/structured-agent-session-gate'

export function requireBoundControlCapability(ctx: RpcContext): void {
  requireStructuredCapability(ctx)
  if (
    ctx.clientKind !== undefined &&
    (!ctx.clientCapabilities?.includes(AGENT_SESSION_BOUND_CONTROL_CAPABILITY) ||
      !ctx.clientCapabilities.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY))
  ) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'clientCapabilityMissing'
    })
  }
}
