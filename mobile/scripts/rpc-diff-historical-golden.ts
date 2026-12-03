import { createHash } from 'node:crypto'
import {
  canonicalJson,
  valueHash
} from '../src/test-support/rpc-recording/goldens/golden-value-pool'
import type { RecordedValue } from '../src/test-support/rpc-recording/goldens/recording-values'

const BROKEN_POINTER_GOLDEN = 'de40d1cac160196739ee653470a5c4567135bc1584339517ac0d72fddd3c78ec'

/** Repair only the known historical upstream file; current files retain strict hash validation. */
export function repairHistoricalGolden(file: unknown, id: string): unknown {
  if (id !== 'browser-pointer-click-fallback') {
    return file
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git JSON contains only recorded JSON values.
  const value = file as RecordedValue
  if (createHash('sha256').update(canonicalJson(value)).digest('hex') !== BROKEN_POINTER_GOLDEN) {
    return file
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the exact canonical digest pins this historical schema.
  const golden = file as { values: Record<string, RecordedValue>; recording: RecordedValue }
  const renamed = new Map(
    Object.entries(golden.values).map(([key, entry]) => [key, valueHash(entry)])
  )
  const references = (entry: RecordedValue): RecordedValue => {
    if (typeof entry === 'string') {
      return renamed.get(entry) ?? entry
    }
    if (Array.isArray(entry)) {
      return entry.map(references)
    }
    if (entry !== null && typeof entry === 'object') {
      return Object.fromEntries(
        Object.entries(entry).map(([key, child]) => [key, references(child)])
      )
    }
    return entry
  }
  return {
    ...golden,
    values: Object.fromEntries(
      Object.entries(golden.values).map(([key, entry]) => [renamed.get(key), entry])
    ),
    recording: references(golden.recording)
  }
}
