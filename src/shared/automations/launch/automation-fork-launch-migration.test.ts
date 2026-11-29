import { describe, expect, it } from 'vitest'
import { automationCanonicalLaunchSetup } from './automation-canonical-launch-setup'
import { applyAutomationLaunchSetupPatch } from './automation-launch-setup'
import { automationLaunchInputs } from './automation-launch-choices'
import { assertAutomationAgentFlags } from '../../automation-model'

describe('fork automation launch compatibility', () => {
  it('preserves flags on rebind and lets edited fields override a copied setup', () => {
    const current = {
      agentId: 'grok' as const,
      agentProfile: 'minimal' as const,
      agentFlags: '--verbose'
    }
    expect(applyAutomationLaunchSetupPatch({ agentId: 'claude' }, current)).toMatchObject({
      agentId: 'claude',
      agentProfile: null,
      agentFlags: '--verbose'
    })
    expect(
      applyAutomationLaunchSetupPatch(
        {
          agentId: 'grok',
          agentProfile: null,
          agentFlags: '',
          launchSetupPatch: {
            copy: { agentProfile: current.agentProfile, agentFlags: current.agentFlags }
          }
        },
        current
      )
    ).toMatchObject({ agentProfile: null, agentFlags: null })
  })
  it('keeps dedicated flags separate from upstream extras and carries the Grok profile', () => {
    const legacy = {
      agentId: 'grok' as const,
      model: 'deepseek-v4-flash',
      reasoningEffort: 'max' as const,
      agentProfile: 'minimal' as const,
      agentFlags: '--verbose',
      extraAgentArgs: '--no-update'
    }
    const setup = automationCanonicalLaunchSetup(legacy)
    expect(setup).toMatchObject({
      launchPreferences: { model: legacy.model },
      agentProfile: 'minimal',
      agentFlags: '--verbose',
      extraAgentArgs: '--no-update'
    })
    expect(automationCanonicalLaunchSetup(setup)).toEqual(setup)
    expect(automationLaunchInputs('grok', setup).sessionOptions).toMatchObject({
      model: legacy.model,
      agentProfile: 'minimal',
      extraArgs: '--verbose'
    })
  })

  it('prefers canonical choices over stale legacy values and honors a later clear', () => {
    const legacy = { agentId: 'grok' as const, model: 'old-model' }
    const changed = applyAutomationLaunchSetupPatch(
      {
        agentId: 'grok',
        launchSetupPatch: { choices: { model: 'new-model' } }
      },
      legacy
    )
    expect(automationCanonicalLaunchSetup({ ...legacy, ...changed }).launchPreferences?.model).toBe(
      'new-model'
    )
    const cleared = applyAutomationLaunchSetupPatch(
      { agentId: 'grok', model: null },
      { ...legacy, ...changed }
    )
    expect(
      automationCanonicalLaunchSetup({ ...legacy, ...cleared }).launchPreferences?.model
    ).toBeNull()
  })

  it('rejects flags that override dedicated choices and refuses flag reuse', () => {
    expect(() =>
      applyAutomationLaunchSetupPatch({ agentId: 'grok', agentFlags: '--model=other' })
    ).toThrow(/may not override/)
    expect(() =>
      applyAutomationLaunchSetupPatch({
        agentId: 'grok',
        launchSetupPatch: { agentFlags: '--effort=high' }
      })
    ).toThrow(/may not override/)
    expect(() =>
      assertAutomationAgentFlags({ agentFlags: '--verbose', reuseSession: true })
    ).toThrow(/fresh session/)
  })
})
