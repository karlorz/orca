import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import {
  QUALIFICATION_CPU_MAX,
  QUALIFICATION_MEMORY_MAX_BYTES,
  QUALIFICATION_SCRATCH_MAX_BYTES,
  type QualificationEndpointSpec,
  type QualificationIsolationSpec
} from './daemon-adapter-qualification-types'

export const SHA256_RE = /^[0-9a-f]{64}$/
export const COMMIT_RE = /^[0-9a-f]{7,40}$/
export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
export const SOCKET_NAME_RE = /^daemon-v\d+\.sock$/
export const TOKEN_NAME_RE = /^daemon-v\d+\.token$/
export const PID_NAME_RE = /^daemon-v\d+\.pid$/
export const RELATIVE_DIR_RE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/
export const PTS_RE = /^\/dev\/pts\/\d+$/

export const MANIFEST_KEYS = [
  'schema',
  'runId',
  'createdAtUnixMs',
  'expiresAtUnixMs',
  'phaseBudgetMs',
  'case',
  'source',
  'package',
  'root',
  'paths',
  'endpoints',
  'session',
  'isolation'
] as const

export function assertPlainObject(value: unknown, code: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new QualificationAdmissionError(code, code)
  }
}

export function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], code: string): void {
  const actual = Object.keys(value)
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) {
    throw new QualificationAdmissionError(code, `${code}: unexpected_or_missing_fields`)
  }
}

export function requiredString(value: unknown, code: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    throw new QualificationAdmissionError(code, code)
  }
  if (value.includes('\0') || /[\r\n]/.test(value)) {
    throw new QualificationAdmissionError(code, code)
  }
  return value
}

export function requiredFiniteInt(value: unknown, code: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new QualificationAdmissionError(code, code)
  }
  return value
}

export function parseEndpoint(value: unknown, code: string): QualificationEndpointSpec {
  assertPlainObject(value, code)
  assertExactKeys(value, ['protocolVersion', 'socketName', 'tokenName', 'pidName'], code)
  const protocolVersion = requiredFiniteInt(value.protocolVersion, `${code}.protocolVersion`, 1, 10_000)
  const socketName = requiredString(value.socketName, `${code}.socketName`)
  const tokenName = requiredString(value.tokenName, `${code}.tokenName`)
  const pidName = requiredString(value.pidName, `${code}.pidName`)
  if (!SOCKET_NAME_RE.test(socketName) || socketName !== `daemon-v${protocolVersion}.sock`) {
    throw new QualificationAdmissionError(`${code}.socketName`, `${code}.socketName`)
  }
  if (!TOKEN_NAME_RE.test(tokenName) || tokenName !== `daemon-v${protocolVersion}.token`) {
    throw new QualificationAdmissionError(`${code}.tokenName`, `${code}.tokenName`)
  }
  if (!PID_NAME_RE.test(pidName) || pidName !== `daemon-v${protocolVersion}.pid`) {
    throw new QualificationAdmissionError(`${code}.pidName`, `${code}.pidName`)
  }
  return { protocolVersion, socketName, tokenName, pidName }
}

export function parseIsolation(value: unknown): QualificationIsolationSpec {
  assertPlainObject(value, 'isolation')
  assertExactKeys(
    value,
    ['runIdentity', 'cgroupPath', 'cpuMax', 'memoryMaxBytes', 'pidsMax', 'scratchMaxBytes'],
    'isolation'
  )
  const runIdentity = requiredString(value.runIdentity, 'isolation.runIdentity')
  if (!RUN_ID_RE.test(runIdentity)) {
    throw new QualificationAdmissionError('isolation.runIdentity', 'isolation.runIdentity')
  }
  const cgroupPath = requiredString(value.cgroupPath, 'isolation.cgroupPath')
  if (!cgroupPath.startsWith('/') || cgroupPath.includes('..')) {
    throw new QualificationAdmissionError('isolation.cgroupPath', 'isolation.cgroupPath')
  }
  return {
    runIdentity,
    cgroupPath,
    cpuMax: requiredFiniteInt(value.cpuMax, 'isolation.cpuMax', 1, QUALIFICATION_CPU_MAX),
    memoryMaxBytes: requiredFiniteInt(
      value.memoryMaxBytes,
      'isolation.memoryMaxBytes',
      1,
      QUALIFICATION_MEMORY_MAX_BYTES
    ),
    pidsMax: requiredFiniteInt(value.pidsMax, 'isolation.pidsMax', 1, 4096),
    scratchMaxBytes: requiredFiniteInt(
      value.scratchMaxBytes,
      'isolation.scratchMaxBytes',
      1,
      QUALIFICATION_SCRATCH_MAX_BYTES
    )
  }
}
