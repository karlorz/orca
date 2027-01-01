import { describe, expect, it } from 'vitest'
import {
  assertAutomationAgentFlags,
  buildAutomationModelLaunchPreferences,
  normalizeAutomationAgentFlags,
  validateAutomationAgentFlags
} from './automation-model'

describe('automation agent flags', () => {
  it('normalizes surrounding whitespace and returns trimmed flags', () => {
    expect(normalizeAutomationAgentFlags('  --verbose --add-dir docs  ')).toBe(
      '--verbose --add-dir docs'
    )
  })

  it('rejects all six dedicated choice flags, equals forms, and config effort forms', () => {
    const forbidden = [
      '-m',
      '--model',
      '--agent',
      '--effort',
      '--reasoning-effort',
      '--permission-mode'
    ]
    for (const flag of forbidden) {
      expect(normalizeAutomationAgentFlags(`${flag} value`)).toBeUndefined()
      expect(normalizeAutomationAgentFlags(`${flag}=value`)).toBeUndefined()
    }
    expect(normalizeAutomationAgentFlags('-c model_reasoning_effort=high')).toBeUndefined()
    expect(normalizeAutomationAgentFlags('--config model_reasoning_effort=high')).toBeUndefined()
    expect(normalizeAutomationAgentFlags('-cmodel_reasoning_effort=high')).toBeUndefined()
    expect(normalizeAutomationAgentFlags('--config=model_reasoning_effort=high')).toBeUndefined()
  })

  it('validates trimmed flags, treats blank as unset, and throws on forbidden or malformed input', () => {
    expect(validateAutomationAgentFlags('  --verbose  ')).toBe('--verbose')
    expect(validateAutomationAgentFlags('   ')).toBeUndefined()
    expect(validateAutomationAgentFlags(undefined)).toBeUndefined()
    expect(() => validateAutomationAgentFlags('--model=other')).toThrow(/may not override/)
    expect(() => validateAutomationAgentFlags('--permission-mode full')).toThrow(/may not override/)
    expect(() => validateAutomationAgentFlags('--add-dir "unclosed')).toThrow(/Invalid agent flags/)
  })

  it('refuses agent flags with session reuse and allows fresh sessions or blank flags', () => {
    expect(() =>
      assertAutomationAgentFlags({ reuseSession: true, agentFlags: '--verbose' })
    ).toThrow(/fresh session/)
    expect(() =>
      assertAutomationAgentFlags({ reuseSession: false, agentFlags: '--verbose' })
    ).not.toThrow()
    expect(() =>
      assertAutomationAgentFlags({ reuseSession: true, agentFlags: '   ' })
    ).not.toThrow()
    expect(() => assertAutomationAgentFlags({ reuseSession: true })).not.toThrow()
  })

  it('builds launch preferences from agent flags with or without a verified model', () => {
    expect(buildAutomationModelLaunchPreferences('grok', undefined, undefined, undefined, '--verbose')).toEqual({
      extraArgs: '--verbose'
    })
    expect(
      buildAutomationModelLaunchPreferences(
        'grok',
        'custom-model-slug',
        undefined,
        undefined,
        '--verbose'
      )
    ).toMatchObject({ model: 'custom-model-slug', extraArgs: '--verbose' })
  })
})
