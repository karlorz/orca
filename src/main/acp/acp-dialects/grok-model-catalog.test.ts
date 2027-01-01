import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { acpModelMenuModels } from '../options/acp-model-menu'
import type { ModelInfo, SessionConfigOption } from '../generated/acp-protocol.generated'
import { GROK_ACP_DIALECT } from './grok-dialect'
import { grokModelCatalogFromState, grokModelEfforts } from './grok-model-catalog'

const grok47 = JSON.parse(
  readFileSync(join(import.meta.dirname, '../fixtures/grok-v1-model.json'), 'utf8')
) as ModelInfo

const SESSION_EFFORT: Extract<SessionConfigOption, { type: 'select' }> = {
  id: 'reasoning_effort',
  name: 'Reasoning effort',
  category: 'thought_level',
  type: 'select',
  currentValue: 'high',
  options: ['minimal', 'low', 'medium', 'high', 'xhigh'].map((value) => ({ value, name: value }))
}

describe('grokModelEfforts', () => {
  it('keeps an advertised menu 1:1 and never invents Min', () => {
    const advertised = grokModelEfforts(grok47)
    expect(advertised?.efforts.map(({ value }) => value)).toEqual([
      'xhigh',
      'high',
      'medium',
      'low'
    ])
    expect(advertised?.efforts.some((choice) => choice.value === 'minimal')).toBe(false)
  })

  it('applies the upstream built-in fallback when a reasoning model advertises no menu', () => {
    const expected = [
      { value: 'minimal', label: 'Minimal' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'X-High' }
    ]
    expect(
      grokModelEfforts({
        _meta: { supportsReasoningEffort: true }
      })
    ).toEqual({ efforts: expected, declaredDefaultEffort: null })
    expect(
      grokModelEfforts({
        _meta: { supportsReasoningEffort: true, reasoningEfforts: [] }
      })?.efforts.map(({ value }) => value)
    ).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
  })

  it('returns an empty menu when the model does not reason', () => {
    expect(grokModelEfforts({ _meta: { supportsReasoningEffort: false } })).toEqual({
      efforts: [],
      declaredDefaultEffort: null
    })
    expect(grokModelEfforts({})).toEqual({ efforts: [], declaredDefaultEffort: null })
  })
})

describe('grokModelCatalogFromState', () => {
  it('overlays the seed family only on the session-free listing', () => {
    const models = grokModelCatalogFromState({
      currentModelId: 'kimi-k3-256k',
      availableModels: [
        grok47,
        {
          modelId: 'kimi-k3-256k',
          name: 'Kimi K3',
          _meta: { supportsReasoningEffort: true }
        },
        {
          modelId: 'kimi-k3-turbo',
          name: 'Kimi K3 Turbo',
          _meta: { supportsReasoningEffort: true }
        },
        {
          modelId: 'flash-non-reasoning',
          name: 'Flash Non-Reasoning',
          _meta: { supportsReasoningEffort: false }
        }
      ]
    })
    expect(
      models.find((model) => model.id === 'grok-4.7')?.efforts.map(({ value }) => value)
    ).toEqual(['xhigh', 'high', 'medium', 'low'])
    expect(
      models.find((model) => model.id === 'kimi-k3-256k')?.efforts.map(({ value }) => value)
    ).toEqual(['high', 'max'])
    expect(models.find((model) => model.id === 'kimi-k3-256k')?.effortsKnown).toBeUndefined()
    expect(models.find((model) => model.id === 'kimi-k3-turbo')).toMatchObject({
      efforts: [],
      effortsKnown: false
    })
    const nonReasoning = models.find((model) => model.id === 'flash-non-reasoning')
    expect(nonReasoning).toMatchObject({
      id: 'flash-non-reasoning',
      efforts: [],
      declaredDefaultEffort: null
    })
    expect(nonReasoning).not.toHaveProperty('effortsKnown')
  })

  it('keeps Grok reasoning choices when their descriptions are null or absent', () => {
    const [custom, plain] = grokModelCatalogFromState({
      currentModelId: 'model-b',
      availableModels: [
        {
          modelId: 'model-b',
          name: 'Custom model',
          _meta: {
            supportsReasoningEffort: true,
            reasoningEffort: 'none',
            reasoningEfforts: [
              { id: 'none', value: 'none', label: 'None', description: null, default: false },
              { id: 'low', value: 'low', label: 'Low' },
              { id: 'high', value: 'high', label: 'High', description: 'More reasoning' },
              { id: 'max', value: 'max', label: 'Max', description: null, default: false }
            ]
          }
        },
        { modelId: 'plain', name: 'Plain model', _meta: { agentType: 'grok-build-plan' } }
      ]
    })

    expect(custom).toMatchObject({
      id: 'model-b',
      efforts: [
        { value: 'none', label: 'None' },
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High', description: 'More reasoning' },
        { value: 'max', label: 'Max' }
      ],
      declaredDefaultEffort: 'none'
    })
    expect(plain).toMatchObject({ id: 'plain', efforts: [] })
  })
})

describe('live Grok Chat effort menu', () => {
  it('lets advertised efforts outrank the live thought_level select', () => {
    const models = acpModelMenuModels({
      dialect: GROK_ACP_DIALECT,
      modelOption: null,
      effortOption: SESSION_EFFORT,
      state: { currentModelId: 'grok-4.7', availableModels: [grok47] },
      currentModel: 'grok-4.7'
    })
    expect(models[0]?.efforts.map(({ value }) => value)).toEqual(['xhigh', 'high', 'medium', 'low'])
  })

  it('shows the live select for a running model whose advertised menu is empty', () => {
    const kimi: ModelInfo = {
      modelId: 'kimi-k3-256k',
      name: 'Kimi K3',
      _meta: { supportsReasoningEffort: false }
    }
    const models = acpModelMenuModels({
      dialect: GROK_ACP_DIALECT,
      modelOption: null,
      effortOption: SESSION_EFFORT,
      state: { currentModelId: 'kimi-k3-256k', availableModels: [kimi, grok47] },
      currentModel: 'kimi-k3-256k'
    })
    expect(
      models.find((model) => model.id === 'kimi-k3-256k')?.efforts.map(({ value }) => value)
    ).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
    expect(
      models.find((model) => model.id === 'grok-4.7')?.efforts.map(({ value }) => value)
    ).toEqual(['xhigh', 'high', 'medium', 'low'])
  })

  it('keeps unobserved non-reasoning menus known-empty without copying the live select or a seed overlay', () => {
    const kimi: ModelInfo = {
      modelId: 'kimi-k3-256k',
      name: 'Kimi K3',
      _meta: { supportsReasoningEffort: false }
    }
    const models = acpModelMenuModels({
      dialect: GROK_ACP_DIALECT,
      modelOption: null,
      effortOption: SESSION_EFFORT,
      state: { currentModelId: 'grok-4.7', availableModels: [grok47, kimi] },
      currentModel: 'grok-4.7'
    })
    const menu = models.find((model) => model.id === 'kimi-k3-256k')
    expect(menu).toMatchObject({ efforts: [], declaredDefaultEffort: null })
    expect(menu).not.toHaveProperty('effortsKnown')
    expect(menu?.efforts.map(({ value }) => value)).not.toEqual([
      'minimal', 'low', 'medium', 'high', 'xhigh'
    ])
  })
})

describe('Grok catalog demand', () => {
  it('does not start extra listing sessions when a Grok read names a selected model', () => {
    // usesModelSpecificAcpEfforts('grok') passes selectedModel to lookup want(); Grok lists
    // through initialize and has neither probesModelEfforts nor effortChangesModel, so demand
    // cannot open the session-switch loop in acp-listing-session-models.ts.
    const spec = acpLaunchSpecFor('grok')
    expect(spec?.modelDiscovery?.kind).toBe('initialize')
    expect(spec?.launchesWithModel).toBeUndefined()
    expect(GROK_ACP_DIALECT.probesModelEfforts).toBeUndefined()
    expect(GROK_ACP_DIALECT.effortChangesModel).toBeUndefined()
  })
})

it('names the model a new Grok session opens on as the listing default', () => {
  const models = grokModelCatalogFromState({
    currentModelId: 'grok-b',
    availableModels: [
      { modelId: 'grok-a', name: 'Grok A' },
      { modelId: 'grok-b', name: 'Grok B' }
    ]
  })

  expect(models.map(({ id, isDefault }) => ({ id, isDefault }))).toEqual([
    { id: 'grok-a', isDefault: false },
    { id: 'grok-b', isDefault: true }
  ])
})

it('keeps session-free no-menu reasoning models unknown unless their seed family matches', () => {
  const models = grokModelCatalogFromState({
    currentModelId: 'grok-4.7',
    availableModels: [
      { modelId: 'grok-4.7', name: 'Grok 4.7' },
      { modelId: 'unknown-reasoning-model', name: 'Unknown', _meta: { supportsReasoningEffort: true } }
    ]
  })
  expect(models.find((model) => model.id === 'unknown-reasoning-model')).toMatchObject({
    efforts: [],
    effortsKnown: false
  })
  expect(models.find((model) => model.id === 'grok-4.7')?.isDefault).toBe(true)
})
