import { describe, expect, it } from 'vitest'
import {
  fillsLiveModelsFromCatalog,
  usesModelSpecificAcpEfforts
} from './agent-model-catalog-ownership'

describe('usesModelSpecificAcpEfforts', () => {
  it('includes grok so unknown live menus can be filled from the session-free listing', () => {
    expect(usesModelSpecificAcpEfforts('grok')).toBe(true)
    expect(fillsLiveModelsFromCatalog('grok')).toBe(true)
  })

  it('keeps the other model-specific ACP agents', () => {
    expect(usesModelSpecificAcpEfforts('omp')).toBe(true)
    expect(usesModelSpecificAcpEfforts('dsh')).toBe(true)
    expect(usesModelSpecificAcpEfforts('opencode')).toBe(true)
    expect(usesModelSpecificAcpEfforts('kilo')).toBe(true)
    expect(usesModelSpecificAcpEfforts('claude')).toBe(false)
    expect(usesModelSpecificAcpEfforts('cursor')).toBe(false)
  })
})
