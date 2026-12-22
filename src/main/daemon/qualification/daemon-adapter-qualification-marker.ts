import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export const MARKER_CORRELATION_RE = /^[A-Za-z0-9]{8,32}$/
export const MARKER_OUTPUT_BUDGET_BYTES = 65_536
export const MARKER_COMMAND_PREFIX = "printf '%s\\n' '"

export type MarkerCommand = {
  command: string
  expectedLine: string
}

export type PhaseClock = {
  nowMs: () => number
  wait: (ms: number, signal: AbortSignal) => Promise<void>
}

export const defaultPhaseClock: PhaseClock = {
  nowMs: () => performance.now(),
  wait: (ms, signal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms)
      const onAbort = () => {
        clearTimeout(timer)
        reject(signal.reason ?? new Error('aborted'))
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
}

const utf8 = new TextEncoder()

export function buildMarkerCommand(correlation: string): MarkerCommand {
  if (!MARKER_CORRELATION_RE.test(correlation)) {
    throw new QualificationAdmissionError('marker_correlation', 'marker_correlation')
  }
  return {
    command: `${MARKER_COMMAND_PREFIX}${correlation}'`,
    expectedLine: correlation
  }
}

export function utf8ByteLength(text: string): number {
  return utf8.encode(text).length
}

export function accumulateOutputChunks(
  chunks: readonly string[],
  maxBytes = MARKER_OUTPUT_BUDGET_BYTES
): { text: string; overflow: boolean } {
  let text = ''
  let bytes = 0
  for (const chunk of chunks) {
    const size = utf8ByteLength(chunk)
    if (bytes + size > maxBytes) {
      return { text, overflow: true }
    }
    bytes += size
    text += chunk
  }
  return { text, overflow: false }
}

function completeLines(text: string): string[] {
  const parts = text.split(/\r\n|\n|\r/)
  if (!/(?:\r\n|\n|\r)$/.test(text)) {
    parts.pop()
  }
  return parts
}

export type MarkerMatch = 'passed' | 'echo_only' | 'mismatch' | 'overflow' | 'timeout'

export function matchCommandResponse(input: {
  command: string
  expectedLine: string
  accumulated: string
  overflow?: boolean
  timedOut?: boolean
}): MarkerMatch {
  if (input.timedOut) {
    return 'timeout'
  }
  if (input.overflow) {
    return 'overflow'
  }
  const lines = completeLines(input.accumulated)
  const isEcho = (line: string): boolean =>
    line === input.command || line.startsWith(input.command)
  const responseLines = lines.filter((line) => line.length > 0 && !isEcho(line))
  if (responseLines.includes(input.expectedLine)) {
    return 'passed'
  }
  if (input.timedOut === undefined && lines.some(isEcho) && responseLines.length === 0) {
    return 'echo_only'
  }
  return 'mismatch'
}

export function markerMatchIsPass(match: MarkerMatch): boolean {
  return match === 'passed'
}

export async function collectBoundedFramedResponse(input: {
  subscribe: (cb: (chunk: string) => void) => () => void
  write: () => void
  command: string
  expectedLine: string
  deadlineMs: number
  clock: PhaseClock
  maxBytes?: number
}): Promise<{ match: MarkerMatch; text: string }> {
  const maxBytes = input.maxBytes ?? MARKER_OUTPUT_BUDGET_BYTES
  const remainingMs = input.deadlineMs - input.clock.nowMs()
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { match: 'timeout', text: '' }
  }
  const abort = new AbortController()
  let text = ''
  let bytes = 0
  let settled: MarkerMatch | null = null
  const settle = (match: MarkerMatch) => {
    if (settled) {
      return
    }
    settled = match
    abort.abort()
  }
  const unsubscribe = input.subscribe((chunk) => {
    if (settled) {
      return
    }
    const size = utf8ByteLength(chunk)
    if (bytes + size > maxBytes) {
      settle('overflow')
      return
    }
    bytes += size
    text += chunk
    const match = matchCommandResponse({
      command: input.command,
      expectedLine: input.expectedLine,
      accumulated: text
    })
    if (match === 'passed' || match === 'overflow') {
      settle(match)
    }
  })
  try {
    input.write()
    if (!settled) {
      const waitMs = Math.max(0, input.deadlineMs - input.clock.nowMs())
      try {
        await input.clock.wait(waitMs, abort.signal)
      } catch {
        // aborted because a framed response or overflow settled
      }
    }
    if (settled) {
      return { match: settled, text }
    }
    return {
      match: matchCommandResponse({
        command: input.command,
        expectedLine: input.expectedLine,
        accumulated: text,
        timedOut: true
      }),
      text
    }
  } finally {
    unsubscribe()
    if (!abort.signal.aborted) {
      abort.abort()
    }
  }
}
