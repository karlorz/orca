import { rewriteAgentChoiceSettings } from '../../../agent-launch/choices/agent-choice-settings'
import { hasAgentModelOptionValues } from '../../../agent-launch/choices/agent-choice-layers'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import { getAgentSessionOptionLaunchCatalog } from '../agent-session-option-catalog'
import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import { agentPermissionArgsForLaunch } from '../../../agent-launch/permissions/agent-permission-args'
import {
  readLaunchPermissionChoice,
  agentPermissionHasTerminalChoice
} from '../../../agent-launch/permissions/tui-agent-permission-choice'
import { isTuiAgent } from '../../../agent-launch/catalog/tui-agent-config'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '../../../agent-launch/startup/tui-agent-startup-shell'
import { decodeCatalogOptionValue } from '../selection/structured-agent-session-option-codec'
import {
  launchAcceptsChoice,
  launchModelValues,
  launchOptionsFor,
  resolveModelOptionLaunch,
  type ResolvedSessionOptionLaunch
} from './agent-session-option-launch-model'

export type { ResolvedSessionOptionLaunch }
export { launchAcceptsChoice }

export function removeOverriddenAgentSessionArgs(
  agent: AgentType,
  values: Record<string, SessionOptionValue> | null | undefined,
  tokens: readonly string[]
): readonly string[] {
  if (!hasAgentModelOptionValues(values)) {
    return tokens
  }
  let result = [...tokens]
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!catalog || !values) {
    return result
  }
  const modelId = typeof values.model === 'string' ? values.model : null
  if (modelId) {
    result = catalog.modelApply.removeAgentArgs?.(result) ?? result
  }
  for (const option of launchOptionsFor(catalog, modelId, values).options) {
    const value = values[option.id]
    if (value !== undefined && option.apply.removeAgentArgs) {
      const settings = option.apply.cli?.find((form) => form.kind === 'settings')
      const decoded = decodeCatalogOptionValue(option.kind, value)
      result = settings
        ? decoded === undefined
          ? result
          : rewriteAgentChoiceSettings(agent, settings.names, result, settings.key, decoded)
        : option.apply.removeAgentArgs(result)
    }
  }
  return result
}

/** Independent CLI options cannot ride the legacy model/effort/mode preferences. */
export function hasIndependentAgentLaunchOptions(
  agent: AgentType,
  values: Readonly<Record<string, unknown>>
): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  return (
    !!catalog &&
    launchOptionsFor(
      catalog,
      typeof values.model === 'string' ? values.model : null,
      values
    ).options.some((option) => {
      const value = values[option.id]
      return (
        option.id !== 'effort' &&
        !option.apply.composedIntoModel &&
        !!option.apply.launchArgs &&
        decodeCatalogOptionValue(
          option.kind,
          typeof value === 'string' || typeof value === 'boolean' ? value : undefined
        ) !== undefined
      )
    })
  )
}

export function resolveAgentSessionOptionLaunch(
  agent: AgentType,
  values: Record<string, SessionOptionValue> | null | undefined,
  trailingAgentArgs: readonly string[] = [],
  includeCatalogDefaults = true,
  permissionTrailingArgs = trailingAgentArgs,
  modelContext?: string,
  effortContext?: string
): ResolvedSessionOptionLaunch {
  const resolved = resolveModelOptionLaunch(
    agent,
    values,
    trailingAgentArgs,
    includeCatalogDefaults,
    permissionTrailingArgs,
    modelContext,
    effortContext
  )
  const terminator = trailingAgentArgs.indexOf('--')
  const optionArgs = terminator === -1 ? trailingAgentArgs : trailingAgentArgs.slice(0, terminator)
  if (
    agent === 'grok' &&
    values?.agentProfile === 'minimal' &&
    !optionArgs.some((token) => token === '--agent' || token.startsWith('--agent='))
  ) {
    resolved.args.unshift('--agent', 'minimal')
    resolved.appliedValues.agentProfile = 'minimal'
  }
  const permission = readLaunchPermissionChoice(values)
  if (!permission || !isTuiAgent(agent) || !agentPermissionHasTerminalChoice(agent, permission)) {
    return resolved
  }
  const userArgs = permissionTrailingArgs.map((token) => quoteStartupArg(token, 'posix')).join(' ')
  const text = agentPermissionArgsForLaunch(agent, permission, userArgs)
  if (text === null) {
    return resolved
  }
  const parsed = tokenizeStartupCommand(text, 'posix')
  const permissionArgs = parsed.ok ? parsed.tokens : []
  return {
    args: [...resolved.args, ...permissionArgs],
    permissionArgs,
    appliedValues: { ...resolved.appliedValues, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission }
  }
}

/** The model id a launch passes, with the options its argv composes into it (Cursor) folded in. */
export function composeAgentLaunchModel(
  agent: AgentType,
  values: Readonly<Record<string, unknown>>
): string | undefined {
  const modelId = typeof values.model === 'string' ? values.model.trim() : ''
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!modelId || !catalog?.composeModelValue) {
    return modelId || undefined
  }
  const { model, options } = launchOptionsFor(catalog, modelId, values)
  return catalog.composeModelValue(
    modelId,
    launchModelValues(catalog, model, options, values, false)
  )
}
