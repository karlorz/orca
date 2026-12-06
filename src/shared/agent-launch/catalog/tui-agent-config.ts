import type { TuiAgent } from './tui-agent'
import { skipsLinuxOrcaCliRename } from '../../cli/orca-cli-command-name'
import type { TuiAgentConfig, TuiAgentConfigSource } from './tui-agent-config-types'
import { CLAUDE_FAMILY_TUI_AGENT_CONFIG_SOURCE } from './tui-agent-config-source-claude-family'
import { CODEX_FAMILY_TUI_AGENT_CONFIG_SOURCE } from './tui-agent-config-source-codex-family'
import { LAUNCH_FAMILIES_TUI_AGENT_CONFIG_SOURCE } from './tui-agent-config-source-launch-families'

function resolveTuiAgentConfig(source: TuiAgentConfigSource): TuiAgentConfig {
  return {
    ...source,
    launchCmd: source.launchCmd ?? source.detectCmd,
    expectedProcess: source.expectedProcess ?? source.detectCmd
  }
}

const TUI_AGENT_CONFIG_SOURCE: Record<TuiAgent, TuiAgentConfigSource> = {
  ...CLAUDE_FAMILY_TUI_AGENT_CONFIG_SOURCE,
  ...CODEX_FAMILY_TUI_AGENT_CONFIG_SOURCE,
  ...LAUNCH_FAMILIES_TUI_AGENT_CONFIG_SOURCE
}

export const TUI_AGENT_CONFIG: Record<TuiAgent, TuiAgentConfig> = Object.fromEntries(
  Object.entries(TUI_AGENT_CONFIG_SOURCE).map(([agent, source]) => [
    agent,
    resolveTuiAgentConfig(source)
  ])
) as Record<TuiAgent, TuiAgentConfig>

export function isTuiAgent(value: unknown): value is TuiAgent {
  return typeof value === 'string' && Object.hasOwn(TUI_AGENT_CONFIG, value)
}

export function agentSuppressesOscColorQueryReplies(agent: unknown): boolean {
  return isTuiAgent(agent) && TUI_AGENT_CONFIG[agent].suppressOscColorQueryReplies === true
}

export function getTuiAgentDetectCommands(config: TuiAgentConfig): string[] {
  return [config.detectCmd, ...(config.detectCmdAliases ?? [])]
}

export function getTuiAgentLaunchCommand(
  config: TuiAgentConfig,
  platform: NodeJS.Platform,
  opts?: { isRemote?: boolean }
): string {
  if (platform === 'linux' && skipsLinuxOrcaCliRename(opts?.isRemote)) {
    return config.launchCmd
  }
  return config.launchCmdByPlatform?.[platform] ?? config.launchCmd
}
