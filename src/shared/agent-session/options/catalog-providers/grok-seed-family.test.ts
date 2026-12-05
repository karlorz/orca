import { describe, expect, it } from 'vitest'
import { GROK_SESSION_OPTION_CATALOG } from './agent-session-option-catalog-grok'
import { matchGrokSeedFamily } from './grok-seed-family'

const seedIds = GROK_SESSION_OPTION_CATALOG.models.map(({ id }) => id)

describe('matchGrokSeedFamily', () => {
  it('returns an exact seed id', () => {
    expect(matchGrokSeedFamily(seedIds, 'kimi-k3')).toBe('kimi-k3')
    expect(matchGrokSeedFamily(seedIds, 'grok-4.7-build-fast')).toBe('grok-4.7-build-fast')
  })

  it('matches a context-size suffix onto the longest seed family', () => {
    expect(matchGrokSeedFamily(seedIds, 'kimi-k3-256k')).toBe('kimi-k3')
    expect(matchGrokSeedFamily(seedIds, 'kimi-k3-2m')).toBe('kimi-k3')
    expect(matchGrokSeedFamily(seedIds, 'grok-4.5-256k')).toBe('grok-4.5')
    expect(matchGrokSeedFamily(seedIds, 'flash-max-256K')).toBe('flash-max')
  })

  it('does not treat variant or extra-token suffixes as the same family', () => {
    expect(matchGrokSeedFamily(seedIds, 'kimi-k3-turbo')).toBeUndefined()
    expect(matchGrokSeedFamily(seedIds, 'kimi-k3-mini')).toBeUndefined()
    expect(matchGrokSeedFamily(seedIds, 'flash-max-lite')).toBeUndefined()
    expect(matchGrokSeedFamily(seedIds, 'gpt-6.1-sol-mini')).toBeUndefined()
    expect(matchGrokSeedFamily(seedIds, 'grok-4.7-build-fast')).toBe('grok-4.7-build-fast')
    expect(matchGrokSeedFamily(['grok-4.7'], 'grok-4.7-build-fast')).toBeUndefined()
    expect(matchGrokSeedFamily(seedIds, 'grok-4.50')).toBeUndefined()
    expect(matchGrokSeedFamily(seedIds, 'kimi')).toBeUndefined()
  })

  it('prefers the longest matching seed when two families could apply', () => {
    expect(matchGrokSeedFamily(['kimi', 'kimi-k3'], 'kimi-k3-256k')).toBe('kimi-k3')
  })
})
