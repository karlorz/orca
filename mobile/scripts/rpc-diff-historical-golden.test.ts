import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeGoldenFile } from '../src/test-support/rpc-recording/goldens/golden-difference'
import { repairHistoricalGolden } from './rpc-diff-historical-golden'

const id = 'browser-pointer-click-fallback'
const current = JSON.parse(
  readFileSync(new URL(`../rpc-foundation/goldens/${id}.json`, import.meta.url), 'utf8')
)
const oldAddresses: Record<string, string> = {
  '698022290be3': '002a5bcbde42',
  '53191d844baf': '9855d4ec3415',
  '29d72ecf7376': 'd333a2a9fd72'
}
const original = JSON.parse(
  JSON.stringify(current).replace(
    /698022290be3|53191d844baf|29d72ecf7376/g,
    (key) => oldAddresses[key]!
  )
)

describe('historical pointer-click golden repair', () => {
  it('preserves observations while repairing the exact upstream content addresses', () => {
    expect(() => decodeGoldenFile(original, id)).toThrow('does not hash to its pool key')
    const repaired = decodeGoldenFile(repairHistoricalGolden(original, id), id)
    expect(repaired).toEqual(decodeGoldenFile(current, id))
    expect(original.values).toHaveProperty('002a5bcbde42')
  })

  it('keeps unknown corruptions and other golden identities fail-closed', () => {
    const changed = structuredClone(original)
    changed.values['002a5bcbde42'].ordinal = 999
    expect(repairHistoricalGolden(changed, id)).toBe(changed)
    expect(() => decodeGoldenFile(repairHistoricalGolden(changed, id), id)).toThrow(
      'does not hash to its pool key'
    )
    expect(repairHistoricalGolden(original, 'another-golden')).toBe(original)
  })
})
