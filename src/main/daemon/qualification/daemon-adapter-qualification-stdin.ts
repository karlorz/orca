import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { MAX_QUALIFICATION_MANIFEST_BYTES } from './daemon-adapter-qualification-types'

export type StdinChannel =
  | { mode: 'tty' }
  | { mode: 'none' }
  | {
      mode: 'data'
      read: (maxBytes: number) => Promise<Buffer>
      deadlineMs: number
    }

const utf8Fatal = new TextDecoder('utf-8', { fatal: true })

export function decodeAdmissionUtf8(raw: Buffer): string {
  try {
    return utf8Fatal.decode(raw)
  } catch {
    throw new QualificationAdmissionError('stdin_utf8', 'stdin_utf8')
  }
}

export async function readInheritedAdmissionBytes(
  channel: StdinChannel,
  maxBytes = MAX_QUALIFICATION_MANIFEST_BYTES
): Promise<Buffer | null> {
  if (channel.mode === 'tty' || channel.mode === 'none') {
    return null
  }
  const deadlineMs = channel.deadlineMs
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new QualificationAdmissionError('stdin_deadline', 'stdin_deadline')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let raw: Buffer
  try {
    raw = await Promise.race([
      channel.read(maxBytes + 1),
      new Promise<Buffer>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new QualificationAdmissionError('stdin_deadline', 'stdin_deadline')),
          deadlineMs
        )
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
  if (raw.byteLength === 0) {
    throw new QualificationAdmissionError('stdin_channel_empty', 'stdin_channel_empty')
  }
  if (raw.byteLength > maxBytes) {
    throw new QualificationAdmissionError('stdin_too_large', 'stdin_too_large')
  }
  return raw
}

export function parseInheritedAdmissionJson(raw: Buffer): unknown {
  const text = decodeAdmissionUtf8(raw)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new QualificationAdmissionError('stdin_json', 'stdin_json')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new QualificationAdmissionError('stdin_json', 'stdin_json')
  }
  return parsed
}

export async function readProcessStdinCapped(maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      return Buffer.concat([...chunks, buf]).subarray(0, maxBytes + 1)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}
