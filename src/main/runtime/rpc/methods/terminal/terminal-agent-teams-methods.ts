import { notShared, defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  AgentTeamsPrepareLaunch,
  AgentTeamsTmuxCompat
} from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'

export const TERMINAL_AGENT_TEAMS_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentTeams.tmuxCompat',
    ...notShared('workspace'),
    params: AgentTeamsTmuxCompat,
    handler: async (params, { runtime }) => ({
      tmux: await runtime.handleAgentTeamsTmuxCompat(params)
    })
  }),
  defineMethod({
    name: 'agentTeams.prepareLaunch',
    ...notShared('workspace'),
    params: AgentTeamsPrepareLaunch,
    handler: async ({ paneKey, env, prepareAuth }, { runtime }) => ({
      launch: await runtime.prepareClaudeAgentTeamsLeader({ paneKey, baseEnv: env, prepareAuth })
    })
  })
]
