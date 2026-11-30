import { defineMethod } from '../../core'
import {
  AgentTeamsPrepareLaunch,
  AgentTeamsTmuxCompat
} from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
export const TERMINAL_AGENT_TEAMS_METHODS = [
  defineMethod({
    name: 'agentTeams.tmuxCompat',
    permission: 'workspace',
    params: AgentTeamsTmuxCompat,
    handler: async (params, { runtime }) => ({
      tmux: await runtime.handleAgentTeamsTmuxCompat(params)
    })
  }),
  defineMethod({
    name: 'agentTeams.prepareLaunch',
    permission: 'workspace',
    params: AgentTeamsPrepareLaunch,
    handler: async (params, { runtime }) => ({
      launch: await runtime.prepareClaudeAgentTeamsLeader({
        paneKey: params.paneKey,
        baseEnv: params.env,
        prepareAuth: params.prepareAuth
      })
    })
  })
]
