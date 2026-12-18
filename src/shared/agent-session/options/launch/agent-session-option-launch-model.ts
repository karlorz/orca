import {
  agentChoiceSettingsOccurrences,
  readAgentChoiceSettings
} from '../../../agent-launch/choices/agent-choice-settings'
import { yieldAgentChoicesToArgs } from '../../../agent-launch/choices/agent-choice-layers'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../agent-session-option-catalog'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from '../catalog-providers/agent-session-option-catalog-types'
import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import { decodeCatalogOptionValue } from '../selection/structured-agent-session-option-codec'
import { hasAgentModelOptionValues } from '../../../agent-launch/choices/agent-choice-layers'

export type ResolvedSessionOptionLaunch = {
  args: string[]
  permissionArgs?: readonly string[]
  appliedValues: Record<string, SessionOptionValue>
}

/** Without a model, the catalog's model-independent options still apply; nothing composes. */
export function launchOptionsFor(
  catalog: AgentSessionOptionCatalog,
  modelId: string | null,
  values: Readonly<Record<string, unknown>>
): { model: CatalogModel | null; options: CatalogOption[] } {
  const model = (modelId ? findCatalogModel(catalog, modelId) : null) ?? null
  const options = model?.options ?? catalog.unknownModelOptions ?? []
  return {
    model,
    options: [
      ...options,
      ...(catalog.unknownModelOptions ?? []).filter(
        (option) =>
          !options.some((existing) => existing.id === option.id) &&
          ((option.kind.type === 'select' && option.kind.choices.length === 0) ||
            (values[option.id] !== undefined &&
              !option.apply.composedIntoModel &&
              !!option.apply.cli?.length &&
              !!option.apply.launchArgs))
      )
    ]
  }
}

/** Unlisted models also accept the catalog's launch-only efforts, which their picker menu never offers. */
export function launchAcceptsChoice(
  catalog: AgentSessionOptionCatalog,
  model: CatalogModel | null | undefined,
  option: CatalogOption,
  value: SessionOptionValue
): boolean {
  return (
    option.kind.type === 'select' &&
    (option.kind.choices.some((choice) => choice.value === value) ||
      (!model &&
        option.id === 'effort' &&
        typeof value === 'string' &&
        catalog.unknownModelLaunchOnlyEfforts?.includes(value) === true))
  )
}

export function launchModelValues(
  catalog: AgentSessionOptionCatalog,
  model: CatalogModel | null,
  options: readonly CatalogOption[],
  values: Readonly<Record<string, unknown>>,
  includeCatalogDefaults: boolean
): Record<string, SessionOptionValue> {
  return Object.fromEntries(
    options.flatMap((option) => {
      const raw = values[option.id]
      const explicitValue = decodeCatalogOptionValue(
        option.kind,
        typeof raw === 'string' || typeof raw === 'boolean' ? raw : undefined
      )
      if (explicitValue !== undefined) {
        if (
          !model &&
          option.kind.type === 'select' &&
          option.kind.choices.length > 0 &&
          !launchAcceptsChoice(catalog, model, option, explicitValue)
        ) {
          return []
        }
        return [[option.id, explicitValue]]
      }
      const launchDefault =
        !option.apply.cli?.some((form) => form.kind === 'settings') &&
        !(option.kind.type === 'select' && option.kind.choices.length === 0)
      return model &&
        includeCatalogDefaults &&
        launchDefault &&
        option.kind.defaultValue !== undefined
        ? [[option.id, option.kind.defaultValue]]
        : []
    })
  )
}

export function resolveModelOptionLaunch(
  agent: AgentType,
  values: Record<string, SessionOptionValue> | null | undefined,
  trailingAgentArgs: readonly string[],
  includeCatalogDefaults: boolean,
  originalArgs: readonly string[],
  modelContext?: string,
  effortContext?: string
): ResolvedSessionOptionLaunch {
  if (!hasAgentModelOptionValues(values)) {
    return { args: [], appliedValues: {} }
  }
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const requestedModelId = typeof values?.model === 'string' ? values.model : null
  const modelId = requestedModelId ?? modelContext ?? null
  if (!catalog || !values) {
    return { args: [], appliedValues: {} }
  }

  const { model, options: modelOptions } = launchOptionsFor(catalog, modelId, values)
  const appliedValues: Record<string, SessionOptionValue> = {}
  const args: string[] = []
  const modelValues = yieldAgentChoicesToArgs(
    agent,
    {
      ...launchModelValues(catalog, model, modelOptions, values, includeCatalogDefaults),
      ...(requestedModelId ? { model: requestedModelId } : {})
    },
    trailingAgentArgs
  )
  const modelOverridden = requestedModelId !== null && modelValues.model === undefined
  const composedRequest = modelOptions.some(
    (option) => option.apply.composedIntoModel && modelValues[option.id] !== undefined
  )
  const appliesModel = Boolean(
    modelId &&
    (requestedModelId || composedRequest) &&
    catalog.modelApply.launchArgs &&
    !modelOverridden
  )

  // A raw --effort still composes the resolved leveled Antigravity id, saved or requested (#39556).
  const compositionValues =
    effortContext !== undefined && modelValues.effort === undefined
      ? { ...modelValues, effort: effortContext }
      : modelValues
  // Why: a repeated model flag can prevent the CLI from starting.
  if (modelId && appliesModel && catalog.modelApply.launchArgs) {
    const composedModelId = catalog.composeModelValue
      ? catalog.composeModelValue(modelId, compositionValues)
      : modelId
    args.push(...catalog.modelApply.launchArgs(composedModelId))
    appliedValues.model = modelId
  }
  for (const option of modelOptions) {
    const value = modelValues[option.id]
    if (
      value === undefined ||
      (agent === 'claude' && option.id === 'effort' && value === 'ultracode')
    ) {
      continue
    }
    if (option.apply.composedIntoModel) {
      if (appliesModel) {
        appliedValues[option.id] = value
      }
      continue
    }
    if (
      agent === 'grok' &&
      option.kind.type === 'select' &&
      option.kind.choices.length > 0 &&
      !option.kind.choices.some((choice) => choice.value === value)
    ) {
      continue
    }
    // Why: options belong to the picked model and may be invalid for the user's model.
    if (!option.apply.launchArgs || modelOverridden) {
      continue
    }
    const settings = option.apply.cli?.find((form) => form.kind === 'settings')
    const effective =
      settings && agentChoiceSettingsOccurrences(agent, settings.names, originalArgs).at(-1)
    if (effective && !readAgentChoiceSettings(effective.value)) {
      continue
    }
    const compiled = option.apply.launchArgs(value, originalArgs)
    args.push(...compiled)
    appliedValues[option.id] = value
  }
  return { args, appliedValues }
}
