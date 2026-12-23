import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export const SYSTEMD_INFINITY = 18446744073709551615n
export const USEC_PER_SEC = 1_000_000n
export const USEC_PER_MSEC = 1_000n

export function requireBigInt(value: unknown, code: string): bigint {
  if (typeof value !== 'bigint') {
    throw new QualificationAdmissionError(code, `${code}:not_bigint`)
  }
  return value
}

export function boundedUint64ToNumber(value: bigint, code: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new QualificationAdmissionError(code, `${code}:unsafe_uint64`)
  }
  return Number(value)
}

export function rejectInfinity(value: bigint, code: string): bigint {
  if (value === SYSTEMD_INFINITY) {
    throw new QualificationAdmissionError(code, `${code}:unlimited`)
  }
  return value
}

export function usecToSeconds(value: unknown, code: string): number {
  const usec = rejectInfinity(requireBigInt(value, code), code)
  if (usec % USEC_PER_SEC !== 0n) {
    const ms = boundedUint64ToNumber(usec / USEC_PER_MSEC, code)
    return Math.ceil(ms / 1000)
  }
  return boundedUint64ToNumber(usec / USEC_PER_SEC, code)
}

export function invocationIdFromBytes(value: unknown): string {
  if (!Buffer.isBuffer(value) && !(value instanceof Uint8Array)) {
    throw new QualificationAdmissionError('invocation_id', 'invocation_id:not_bytes')
  }
  const bytes = Buffer.from(value)
  if (bytes.length !== 16) {
    throw new QualificationAdmissionError('invocation_id', `invocation_id:length_${bytes.length}`)
  }
  return bytes.toString('hex')
}

export function requireEmptyExecArray(value: unknown, code: string): null {
  if (!Array.isArray(value)) {
    throw new QualificationAdmissionError(code, `${code}:not_array`)
  }
  if (value.length !== 0) {
    throw new QualificationAdmissionError(code, `${code}:not_empty`)
  }
  return null
}

export function requireExactString<T extends string>(value: unknown, expected: T, code: string): T {
  if (typeof value !== 'string' || value !== expected) {
    throw new QualificationAdmissionError(code, code)
  }
  return value
}

export function requireBooleanTrue(value: unknown, code: string): true {
  if (value !== true) {
    throw new QualificationAdmissionError(code, code)
  }
  return true
}

export function cpuQuotaPercentFromPerSecUsec(value: unknown): number {
  const usec = rejectInfinity(requireBigInt(value, 'cpu_quota'), 'cpu_quota')
  const percent = boundedUint64ToNumber(usec / 10_000n, 'cpu_quota')
  if (percent <= 0) {
    throw new QualificationAdmissionError('cpu_quota', 'cpu_quota')
  }
  return percent
}

export function memoryBytesFromUint64(value: unknown, code: string): number {
  const raw = rejectInfinity(requireBigInt(value, code), code)
  return boundedUint64ToNumber(raw, code)
}
