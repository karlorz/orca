import { AgentSessionControlTargetParams } from '../../../../shared/agent-session-bound-control'
import { requireBoundControlCapability } from './structured-agent-session-bound-control-gate'
import { defineMethod } from '../core'
import { requireStructuredCleanupHost } from './structured-sessions/creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_CONTROL_TARGET_METHOD = defineMethod({
  name: 'agentSession.controlTarget',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: AgentSessionControlTargetParams,
  handler: async (params, ctx) => {
    requireBoundControlCapability(ctx)
    return requireStructuredCleanupHost(ctx).controlTarget(params)
  }
})
