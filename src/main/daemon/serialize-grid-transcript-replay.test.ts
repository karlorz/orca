import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type {
  SerializeFuzzCase,
  SerializeFuzzStep
} from './emulation/testing/serialize-grid-replay-case'
import {
  loadOldSerializer,
  loadNewSerializer,
  runSerializeFuzzCase,
  verdicts,
  type Verdict,
  type NamedSerializer
} from './emulation/testing/serialize-grid-roundtrip'

// Replay captured PTY streams with synthetic resizes and random snapshot boundaries.
// Compare the shipped serializer with the pinned pre-sync build; the environment can select another baseline.
// SERIALIZE_TRANSCRIPT_DIR adds local captures (<name>.txt + .meta.json); SERIALIZE_TRANSCRIPT_SEEDS defaults to 2.

const FIXTURE_DIRS = [
  join(__dirname, '../runtime/__fixtures__'),
  join(__dirname, '__fixtures__/pty-transcripts')
]
const EXTRA_DIR = process.env.SERIALIZE_TRANSCRIPT_DIR
const OLD_ADDON_PATH =
  process.env.ORCA_OLD_SERIALIZE_ADDON ??
  join(__dirname, '__fixtures__/serialize-addon-0.15.0-beta.301.cjs.txt')
const SEEDS = Math.max(1, Number(process.env.SERIALIZE_TRANSCRIPT_SEEDS) || 2)

type Transcript = { name: string; data: string; cols: number; rows: number }
type Schedule = 'none' | 'shrink' | 'shrink-grow' | 'jitter'
const SCHEDULES: readonly Schedule[] = ['none', 'shrink', 'shrink-grow', 'jitter']

function readTranscripts(dir: string): Transcript[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.txt'))
    .map((file) => {
      const metaPath = join(dir, file.replace(/\.txt$/, '.meta.json'))
      const meta: { cols?: number; rows?: number } = existsSync(metaPath)
        ? JSON.parse(readFileSync(metaPath, 'utf8'))
        : {}
      return {
        name: basename(file, '.txt'),
        data: readFileSync(join(dir, file), 'utf8'),
        cols: meta.cols ?? 120,
        rows: meta.rows ?? 40
      }
    })
}

// Preserve surrogate pairs to match decoded PTY chunks.
function chunk(data: string, rng: () => number, count: number): string[] {
  const chunks: string[] = []
  let start = 0
  while (start < data.length) {
    let end = Math.min(data.length, start + 1 + Math.floor(rng() * ((2 * data.length) / count)))
    const code = data.charCodeAt(end - 1)
    end += end < data.length && code >= 0xd800 && code <= 0xdbff ? 1 : 0
    chunks.push(data.slice(start, end))
    start = end
  }
  return chunks
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildReplayCase(
  transcript: Transcript,
  schedule: Schedule,
  conpty: boolean,
  seed: number
): SerializeFuzzCase {
  const rng = mulberry32(seed)
  const chunks = chunk(transcript.data, rng, 24)
  const { cols, rows } = transcript
  const narrow = Math.max(8, Math.floor(cols * (0.4 + rng() * 0.4)))
  const steps: SerializeFuzzStep[] = []
  chunks.forEach((data, i) => {
    const at = i / chunks.length
    const next = (i + 1) / chunks.length
    if (schedule === 'shrink' && at <= 0.5 && next > 0.5) {
      steps.push({ kind: 'resize', cols: narrow, rows })
    }
    if (schedule === 'shrink-grow' && at <= 0.3 && next > 0.3) {
      steps.push({ kind: 'resize', cols: narrow, rows: Math.max(4, rows - 6) })
    }
    if (schedule === 'shrink-grow' && at <= 0.7 && next > 0.7) {
      steps.push({ kind: 'resize', cols, rows })
    }
    if (schedule === 'jitter' && rng() < 0.25) {
      steps.push({ kind: 'resize', cols: Math.max(8, cols + Math.floor(rng() * 21) - 14), rows })
    }
    steps.push({ kind: 'write', data })
    if (rng() < 0.15) {
      steps.push({ kind: 'check', scrollback: rng() < 0.5 ? 5000 : 0 })
    }
  })
  steps.push({ kind: 'check', scrollback: 5000 })
  return {
    seed,
    category: conpty ? 'conpty' : 'normal',
    cols,
    rows,
    sourceScrollback: 1000,
    steps
  }
}

describe('serialize round trip over captured PTY transcripts', () => {
  const transcripts = [
    ...FIXTURE_DIRS.flatMap(readTranscripts),
    ...(EXTRA_DIR ? readTranscripts(EXTRA_DIR) : [])
  ]
  let serializers: NamedSerializer[]
  beforeAll(async () => {
    serializers = await Promise.all([loadOldSerializer(OLD_ADDON_PATH), loadNewSerializer()])
  })

  it.each(transcripts.map((t) => [t.name, t] as const))(
    '%s: no I1 byte diff and no I3 regression under resize schedules',
    async (_name, transcript) => {
      const counts: Partial<Record<Verdict | 'checks', number>> = {}
      const blocking: string[] = []
      const failureSignatures: string[] = []
      for (const schedule of SCHEDULES) {
        const cases: SerializeFuzzCase[] = []
        for (let seed = 1; seed <= SEEDS; seed++) {
          cases.push(buildReplayCase(transcript, schedule, false, seed))
        }
        for (const conpty of [false, true]) {
          for (const replayCase of cases) {
            const { seed } = replayCase
            const testCase: SerializeFuzzCase = {
              ...replayCase,
              category: conpty ? 'conpty' : 'normal'
            }
            const run = await runSerializeFuzzCase(testCase, serializers)
            expect(run.sourceCrash).toBeNull()
            for (const check of run.checks) {
              counts.checks = (counts.checks ?? 0) + 1
              if (process.env.SERIALIZE_FUZZ_REPORT === '1' && check.gridDiff.new) {
                const d = check.gridDiff.new
                console.log(
                  `  ${transcript.name} ${schedule} conpty=${conpty} seed=${seed}: ${d.stage} row=${d.row} ${JSON.stringify(d.expected)?.slice(0, 160)} -> ${JSON.stringify(d.actual)?.slice(0, 160)}`
                )
              }
              if (check.gridDiff.new) {
                const signature = createHash('sha256')
                  .update(JSON.stringify(check.gridDiff.new))
                  .digest('hex')
                failureSignatures.push(
                  `${schedule}/${conpty}/${seed}/${check.stepIndex}:${signature}`
                )
              }
              for (const verdict of verdicts(check, serializers.length > 1)) {
                counts[verdict] = (counts[verdict] ?? 0) + 1
                if (verdict === 'i1-bytes-differ' || verdict === 'regression') {
                  blocking.push(
                    `${verdict} schedule=${schedule} conpty=${conpty} seed=${seed} step=${check.stepIndex} new=${JSON.stringify(check.gridDiff.new)?.slice(0, 400)}`
                  )
                }
              }
            }
          }
        }
      }
      if (process.env.SERIALIZE_FUZZ_REPORT === '1') {
        console.log(`${transcript.name} ${JSON.stringify(counts)}`)
      }
      expect(blocking).toEqual([])
      if (SEEDS === 2 && transcript.name === 'hermes-tui-ready') {
        expect(failureSignatures).toEqual([
          'jitter/false/2/34:0db2561506ff28d2e83276b07bc8684541957f61e488b6f8081627e8cad80c63',
          'jitter/true/2/34:0db2561506ff28d2e83276b07bc8684541957f61e488b6f8081627e8cad80c63'
        ])
      }
      // Pre-#22586 builds reproduce these row-1 bold-attribute diffs on the original capture.
      if (SEEDS === 2 && transcript.name === 'dsb-6-9-0-folder') {
        expect(failureSignatures).toEqual([
          'jitter/false/2/19:2050835176269320209c56be5ae9e525424635dfca511d44d3911d3a22ba9d27',
          'jitter/true/2/19:2050835176269320209c56be5ae9e525424635dfca511d44d3911d3a22ba9d27'
        ])
      }
    },
    600_000
  )
})
