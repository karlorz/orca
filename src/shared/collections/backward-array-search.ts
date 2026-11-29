/** Search from the end without ES2023 Array methods unavailable in mobile Hermes. */
export function findLastMatchingIndex<T>(
  items: readonly T[],
  predicate: (value: T, index: number) => unknown
): number {
  for (let index = items.length - 1; index >= 0; index--) {
    if (predicate(items[index], index)) {
      return index
    }
  }
  return -1
}

export function findLastMatching<T, S extends T>(
  items: readonly T[],
  predicate: (value: T, index: number) => value is S
): S | undefined
export function findLastMatching<T>(
  items: readonly T[],
  predicate: (value: T, index: number) => unknown
): T | undefined
export function findLastMatching<T>(
  items: readonly T[],
  predicate: (value: T, index: number) => unknown
): T | undefined {
  const index = findLastMatchingIndex(items, predicate)
  return index === -1 ? undefined : items[index]
}

export function reversedCopy<T>(items: readonly T[]): T[] {
  const copy: T[] = []
  for (let index = items.length - 1; index >= 0; index--) {
    copy.push(items[index])
  }
  return copy
}
