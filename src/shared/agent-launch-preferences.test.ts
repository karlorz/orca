import { describe, expect, it } from 'vitest'
import { toAgentLaunchPreferences } from './agent-launch/choices/agent-launch-preferences'

describe('toAgentLaunchPreferences', () => {
  it('keeps only supported string launch preferences', () => {
    expect(
      toAgentLaunchPreferences(
        {
          model: ' gpt-5 ',
          effort: 'high',
          mode: 'ask',
          agentProfile: ' minimal ',
          extraArgs: ' --trust-workspace ',
          fastMode: true
        },
        'claude'
      )
    ).toEqual({
      model: 'gpt-5',
      effort: 'high',
      mode: 'ask',
      agentProfile: 'minimal',
      extraArgs: '--trust-workspace'
    })
  })

  it('answers nothing when no preference survives', () => {
    expect(
      toAgentLaunchPreferences({ model: '  ', effort: 123, mode: false, fastMode: true }, 'claude')
    ).toBeUndefined()
    expect(toAgentLaunchPreferences(undefined, 'claude')).toBeUndefined()
  })
})
