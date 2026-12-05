/** Grok discovered ids that only add a context-size suffix keep that seed family's option menu. */

function escapedSeed(seed: string): string {
  return seed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isGrokContextSizeAlias(seed: string, discoveredId: string): boolean {
  return new RegExp(`^${escapedSeed(seed)}-\\d+[km]$`, 'i').test(discoveredId)
}

/** Exact seed id, else the longest seed where `discoveredId` is `seed-<digits><k|m>`. */
export function matchGrokSeedFamily(
  seedIds: readonly string[],
  discoveredId: string
): string | undefined {
  if (seedIds.includes(discoveredId)) {
    return discoveredId
  }
  const matches = seedIds.filter((seed) => isGrokContextSizeAlias(seed, discoveredId))
  return matches.sort((a, b) => b.length - a.length)[0]
}
