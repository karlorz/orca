import {
  findCatalogModel,
  getAgentSessionOptionCatalog
} from './agent-session/options/agent-session-option-catalog'
import { hasUnsafeProviderSessionIdChars } from './agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from './agent-launch/catalog/tui-agent'
import type { AgentLaunchPreferences } from './agent-session/lifecycle/operations/agent-session-host-authority'
import { tokenizeStartupCommand } from './agent-launch/startup/tui-agent-startup-shell'

/** Same bound as `MAX_LAUNCH_PREFERENCE_LENGTH`, which already carries model ids
 *  from pickers and workers over the wire. */
export const MAX_AUTOMATION_MODEL_ID_LENGTH = 512
export const AUTOMATION_REASONING_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra'
] as const
export type AutomationReasoningEffort = (typeof AUTOMATION_REASONING_EFFORTS)[number]

export type AutomationLaunchFields = {
  model?: string | null
  reasoningEffort?: AutomationReasoningEffort | null
  agentProfile?: 'minimal' | null
  /** Fork: free-form provider flags (model/effort flags rejected); upstream's extraAgentArgs is separate. */
  agentFlags?: string | null
}

export type AutomationStoredSession = {
  providerSessionId?: string | null
}

const FORBIDDEN_AUTOMATION_AGENT_FLAGS = new Set([
  '-m',
  '--model',
  '--agent',
  '--effort',
  '--reasoning-effort',
  '--permission-mode'
])

export function normalizeAutomationAgentFlags(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  const parsed = tokenizeStartupCommand(trimmed, 'posix')
  if (!parsed.ok) {
    return undefined
  }
  for (let index = 0; index < parsed.tokens.length; index += 1) {
    const token = parsed.tokens[index]
    const next = parsed.tokens[index + 1]
    if (
      FORBIDDEN_AUTOMATION_AGENT_FLAGS.has(token) ||
      [...FORBIDDEN_AUTOMATION_AGENT_FLAGS].some((flag) => token.startsWith(`${flag}=`)) ||
      ((token === '-c' || token === '--config') && next?.startsWith('model_reasoning_effort=')) ||
      token.startsWith('-cmodel_reasoning_effort=') ||
      token.startsWith('-c=model_reasoning_effort=') ||
      token.startsWith('--config=model_reasoning_effort=') ||
      token.startsWith('model_reasoning_effort=')
    ) {
      return undefined
    }
  }
  return trimmed
}

export function validateAutomationAgentFlags(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined
  }
  const trimmed = value.trim()
  const parsed = tokenizeStartupCommand(trimmed, 'posix')
  if (!parsed.ok) {
    throw new Error(`Invalid agent flags: ${parsed.error}`)
  }
  if (normalizeAutomationAgentFlags(trimmed) === undefined) {
    throw new Error(
      'Agent flags may not override model, agent, effort, reasoning effort, or permission mode.'
    )
  }
  return trimmed
}

/** `undefined` is "unset": the run launches with the agent's configured default. */
export function normalizeAutomationModel(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 &&
    trimmed.length <= MAX_AUTOMATION_MODEL_ID_LENGTH &&
    !hasUnsafeProviderSessionIdChars(trimmed)
    ? trimmed
    : undefined
}

export function normalizeAutomationReasoningEffort(
  value: unknown
): AutomationReasoningEffort | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return (AUTOMATION_REASONING_EFFORTS as readonly string[]).includes(trimmed)
    ? (trimmed as AutomationReasoningEffort)
    : undefined
}

export function isAutomationReasoningEffortSupported(
  agent: TuiAgent,
  model: unknown,
  effort: unknown
): boolean {
  const normalizedModel = normalizeAutomationModel(model)
  const normalizedEffort = normalizeAutomationReasoningEffort(effort)
  if (!normalizedModel || !normalizedEffort) {
    return false
  }
  return getAutomationReasoningEffortChoices(agent, normalizedModel).some(
    (choice) => choice.value === normalizedEffort
  )
}

/** Effort choices share the launch validator's agent/model catalog. */
export function getAutomationReasoningEffortChoices(
  agent: TuiAgent,
  model: unknown
): { value: AutomationReasoningEffort; label: string }[] {
  const catalog = getAgentSessionOptionCatalog(agent)
  const normalizedModel = normalizeAutomationModel(model)
  if (!normalizedModel || !catalog?.modelApply.launchArgs) {
    return []
  }
  const options =
    findCatalogModel(catalog, normalizedModel)?.options ?? catalog.unknownModelOptions ?? []
  const effortOption = options.find((option) => option.id === 'effort')
  if (effortOption?.kind.type !== 'select') {
    return []
  }
  return effortOption.kind.choices.flatMap((choice) => {
    const value = normalizeAutomationReasoningEffort(choice.value)
    return value ? [{ value, label: choice.label }] : []
  })
}

/** Returns the verified model launch preference, or `undefined` for the no-op
 *  path. The session-option catalog is the source of truth for provider flags:
 *  Grok is `-m`, while agents without a catalog model flag deliberately keep
 *  their own configured default instead of receiving a guessed flag. */
export function buildAutomationModelLaunchPreferences(
  agent: TuiAgent,
  model: unknown,
  effort?: unknown,
  agentProfile?: unknown,
  agentFlags?: unknown
): AgentLaunchPreferences | undefined {
  const modelId = normalizeAutomationModel(model)
  const normalizedExtraArgs = normalizeAutomationAgentFlags(agentFlags)
  if (!modelId || !getAgentSessionOptionCatalog(agent)?.modelApply.launchArgs) {
    return normalizedExtraArgs ? { extraArgs: normalizedExtraArgs } : undefined
  }
  const reasoningEffort = isAutomationReasoningEffortSupported(agent, modelId, effort)
    ? normalizeAutomationReasoningEffort(effort)
    : undefined
  const profile = agent === 'grok' && agentProfile === 'minimal' ? 'minimal' : undefined
  return {
    model: modelId,
    ...(reasoningEffort ? { effort: reasoningEffort } : {}),
    ...(profile ? { agentProfile: profile } : {}),
    ...(normalizedExtraArgs ? { extraArgs: normalizedExtraArgs } : {})
  }
}

export const AGENT_FLAGS_REQUIRE_FRESH_SESSION =
  'Agent flags require a fresh session for every run. Turn off session reuse or clear the agent flags.'

/** Fork: same rule as upstream's extras — a reused session never sees new launch flags. */
export function assertAutomationAgentFlags(automation: {
  agentFlags?: string | null
  reuseSession?: boolean
}): void {
  if (automation.reuseSession && automation.agentFlags?.trim()) {
    throw new Error(AGENT_FLAGS_REQUIRE_FRESH_SESSION)
  }
}
