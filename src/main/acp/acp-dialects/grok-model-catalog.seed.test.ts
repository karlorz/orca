import { describe, expect, it } from 'vitest'
import { GROK_SESSION_OPTION_CATALOG } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok'
import { matchGrokSeedFamily } from '../../../shared/agent-session/options/catalog-providers/grok-seed-family'
import { grokModelCatalogFromState, grokModelEfforts } from './grok-model-catalog'

const SEED_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const

describe('grokModelEfforts builtin fallback', () => {
  it('fills built-in efforts when a reasoning model advertises an empty menu and keeps matched default', () => {
    const advertised = grokModelEfforts({
      _meta: { supportsReasoningEffort: true, reasoningEffort: 'high', reasoningEfforts: [] }
    })
    expect(advertised.efforts.map(({ value }) => value)).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh'
    ])
    expect(advertised.declaredDefaultEffort).toBe('high')
    expect(advertised).not.toHaveProperty('defaultEffort')
  })

  it('leaves declaredDefaultEffort unknown when current effort is unmappable onto the built-in menu', () => {
    const advertised = grokModelEfforts({
      _meta: {
        supportsReasoningEffort: true,
        reasoningEffort: 'not-a-builtin',
        reasoningEfforts: []
      }
    })
    expect(advertised.efforts.map(({ value }) => value)).toContain('high')
    expect(advertised.declaredDefaultEffort).toBeNull()
  })

  it('keeps advertised defaultEffort when an entry is marked default', () => {
    const advertised = grokModelEfforts({
      _meta: {
        supportsReasoningEffort: true,
        reasoningEffort: 'low',
        reasoningEfforts: [
          { id: 'low', value: 'low', label: 'Low', default: true },
          { id: 'high', value: 'high', label: 'High' }
        ]
      }
    })
    expect(advertised.defaultEffort).toBe('low')
    expect(advertised.declaredDefaultEffort).toBe('low')
  })

  it('ignores malformed reasoningEfforts entries on a mixed advertised menu', () => {
    const advertised = grokModelEfforts({
      _meta: {
        supportsReasoningEffort: true,
        reasoningEfforts: [null, { value: 'high', label: 'High' }, 12]
      }
    })
    expect(advertised.efforts.map(({ value }) => value)).toEqual(['high'])
    expect(advertised.efforts.some((choice) => choice.value === 'minimal')).toBe(false)
  })
})

describe('grokModelCatalogFromState seed overlay', () => {
  it('names currentModelId as isDefault', () => {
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

  it('overlays exact seed family effort menu when advertised entries are empty', () => {
    expect(GROK_SESSION_OPTION_CATALOG.models.some((model) => model.id === 'grok-4.7')).toBe(true)
    const models = grokModelCatalogFromState({
      currentModelId: 'grok-4.7',
      availableModels: [
        {
          modelId: 'grok-4.7',
          name: 'Grok 4.7',
          _meta: { supportsReasoningEffort: true, reasoningEfforts: [] }
        }
      ]
    })
    expect(models[0]?.isDefault).toBe(true)
    expect(models[0]?.efforts.map(({ value }) => value)).toEqual([...SEED_EFFORTS])
    expect(models[0]?.efforts.map(({ label }) => label)).toEqual([
      'Low',
      'Medium',
      'High',
      'Extra high'
    ])
    expect(models[0]?.declaredDefaultEffort).toBeNull()
  })

  it('overlays longest matching seed context alias', () => {
    expect(matchGrokSeedFamily(['grok-4.7', 'grok-4'], 'grok-4.7-256k')).toBe('grok-4.7')
    const models = grokModelCatalogFromState({
      currentModelId: 'grok-4.7-256k',
      availableModels: [
        {
          modelId: 'grok-4.7-256k',
          name: 'Grok 4.7 256k',
          _meta: { supportsReasoningEffort: true, reasoningEfforts: [] }
        }
      ]
    })
    expect(models[0]?.efforts.map(({ value }) => value)).toEqual([...SEED_EFFORTS])
    expect(models[0]?.isDefault).toBe(true)
  })

  it('treats all-invalid advertised menus as empty advertised and applies seed overlay', () => {
    const models = grokModelCatalogFromState({
      currentModelId: 'grok-4.6',
      availableModels: [
        {
          modelId: 'grok-4.6',
          name: 'Grok 4.6',
          _meta: { supportsReasoningEffort: true, reasoningEfforts: [null, 12, { nope: true }] }
        }
      ]
    })
    expect(models[0]?.efforts.map(({ value }) => value)).toEqual([...SEED_EFFORTS])
  })

  it('marks unknown-family reasoning models as unknown-effort without seed overlay', () => {
    const models = grokModelCatalogFromState({
      currentModelId: 'totally-unknown',
      availableModels: [
        {
          modelId: 'totally-unknown',
          name: 'Unknown',
          _meta: { supportsReasoningEffort: true, reasoningEfforts: [] }
        }
      ]
    })
    expect(models[0]).toMatchObject({
      id: 'totally-unknown',
      isDefault: true,
      efforts: [],
      effortsKnown: false
    })
  })

  it('keeps non-reasoning models as a known empty menu and never seeds them', () => {
    const models = grokModelCatalogFromState({
      currentModelId: 'flash',
      availableModels: [
        {
          modelId: 'flash',
          name: 'Flash',
          _meta: { supportsReasoningEffort: false }
        }
      ]
    })
    expect(models[0]).toMatchObject({
      id: 'flash',
      isDefault: true,
      efforts: [],
      declaredDefaultEffort: null
    })
    expect(models[0]).not.toHaveProperty('effortsKnown')
  })
})
