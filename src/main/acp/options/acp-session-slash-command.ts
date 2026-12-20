import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AvailableCommand } from '../generated/acp-protocol.generated'

export type AcpSkillRowDialect = Pick<AcpDialect, 'skillDescription' | 'skillPath'>

export function isAcpWithheldCommand(
  dialect: Pick<AcpDialect, 'withheldCommands'>,
  name: string
): boolean {
  return dialect.withheldCommands?.includes(name.toLowerCase()) ?? false
}

/** One reported session row as the chat's command or skill. */
export function acpSessionSlashCommand(
  command: AvailableCommand,
  dialect: AcpSkillRowDialect,
  builtin: boolean
): AgentSessionSlashCommand {
  const skillDescription = dialect.skillDescription?.(command) ?? null
  const description = skillDescription ?? command.description
  const path = skillDescription === null ? null : (dialect.skillPath?.(command) ?? null)
  return {
    name: command.name,
    kind: skillDescription === null ? 'command' : 'skill',
    ...(description ? { description } : {}),
    ...(command.input?.hint ? { argumentHint: command.input.hint } : {}),
    ...(path ? { path } : {}),
    ...(builtin ? { builtin: true as const } : {})
  }
}
