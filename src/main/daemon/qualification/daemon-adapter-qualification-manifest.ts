import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import {
  assertExactKeys,
  assertPlainObject,
  COMMIT_RE,
  MANIFEST_KEYS,
  parseEndpoint,
  parseIsolation,
  PTS_RE,
  RELATIVE_DIR_RE,
  requiredFiniteInt,
  requiredString,
  RUN_ID_RE,
  SHA256_RE
} from './daemon-adapter-qualification-manifest-fields'
import {
  MAX_QUALIFICATION_MANIFEST_BYTES,
  QUALIFICATION_ENTRY_ID,
  QUALIFICATION_MANIFEST_SCHEMA,
  QUALIFICATION_PHASE_BUDGET_MS,
  QUALIFICATION_TOTAL_BUDGET_MS,
  type QualificationCase,
  type QualificationEndpointSpec,
  type QualificationManifest
} from './daemon-adapter-qualification-types'

export function parseManifestBytes(raw: Uint8Array): QualificationManifest {
  if (raw.byteLength <= 0 || raw.byteLength > MAX_QUALIFICATION_MANIFEST_BYTES) {
    throw new QualificationAdmissionError('manifest_size', 'manifest_size')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw).toString('utf8'))
  } catch {
    throw new QualificationAdmissionError('manifest_json', 'manifest_json')
  }
  return parseQualificationManifest(parsed)
}

export async function loadQualificationManifest(
  manifestPath: string,
  uid: number | undefined
): Promise<QualificationManifest> {
  if (!isAbsolute(manifestPath)) {
    throw new QualificationAdmissionError('manifest_path_not_absolute', 'manifest_path_not_absolute')
  }
  if (uid === undefined) {
    throw new QualificationAdmissionError('uid_unavailable', 'uid_unavailable')
  }
  const noFollow = constants.O_NOFOLLOW ?? 0
  let handle
  try {
    handle = await open(manifestPath, constants.O_RDONLY | noFollow)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new QualificationAdmissionError('manifest_symlink', 'manifest_symlink')
    }
    throw new QualificationAdmissionError('manifest_missing', 'manifest_missing')
  }
  try {
    const st = await handle.stat()
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new QualificationAdmissionError('manifest_not_regular_file', 'manifest_not_regular_file')
    }
    if (st.uid !== uid || (st.mode & 0o177) !== 0 || (st.mode & 0o600) !== 0o600) {
      throw new QualificationAdmissionError('manifest_owner_mode', 'manifest_owner_mode')
    }
    if (st.size <= 0 || st.size > MAX_QUALIFICATION_MANIFEST_BYTES) {
      throw new QualificationAdmissionError('manifest_size', 'manifest_size')
    }
    const cap = MAX_QUALIFICATION_MANIFEST_BYTES + 1
    const buf = Buffer.alloc(cap)
    const { bytesRead } = await handle.read(buf, 0, cap, 0)
    if (bytesRead > MAX_QUALIFICATION_MANIFEST_BYTES) {
      throw new QualificationAdmissionError('manifest_size', 'manifest_size')
    }
    return parseManifestBytes(buf.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

export function assertManifestSchedule(manifest: QualificationManifest, nowMs: number): void {
  if (manifest.createdAtUnixMs > nowMs) {
    throw new QualificationAdmissionError('manifest_created_in_future', 'manifest_created_in_future')
  }
  if (nowMs >= manifest.expiresAtUnixMs) {
    throw new QualificationAdmissionError('expired', 'expired')
  }
  const span = manifest.expiresAtUnixMs - manifest.createdAtUnixMs
  if (span > QUALIFICATION_TOTAL_BUDGET_MS) {
    throw new QualificationAdmissionError('total_budget', 'total_budget')
  }
  if (manifest.phaseBudgetMs !== QUALIFICATION_PHASE_BUDGET_MS) {
    throw new QualificationAdmissionError('phase_budget', 'phase_budget')
  }
}

export function parseQualificationManifest(value: unknown): QualificationManifest {
  assertPlainObject(value, 'manifest')
  assertExactKeys(value, MANIFEST_KEYS, 'manifest')
  if (value.schema !== QUALIFICATION_MANIFEST_SCHEMA) {
    throw new QualificationAdmissionError('manifest.schema', 'manifest.schema')
  }
  const runId = requiredString(value.runId, 'manifest.runId')
  if (!RUN_ID_RE.test(runId)) {
    throw new QualificationAdmissionError('manifest.runId', 'manifest.runId')
  }
  const createdAtUnixMs = requiredFiniteInt(value.createdAtUnixMs, 'manifest.createdAtUnixMs', 1, Number.MAX_SAFE_INTEGER)
  const expiresAtUnixMs = requiredFiniteInt(value.expiresAtUnixMs, 'manifest.expiresAtUnixMs', 1, Number.MAX_SAFE_INTEGER)
  if (expiresAtUnixMs <= createdAtUnixMs) {
    throw new QualificationAdmissionError('manifest.expiresAtUnixMs', 'manifest.expiresAtUnixMs')
  }
  if (expiresAtUnixMs - createdAtUnixMs > QUALIFICATION_TOTAL_BUDGET_MS) {
    throw new QualificationAdmissionError('total_budget', 'total_budget')
  }
  const phaseBudgetMs = requiredFiniteInt(
    value.phaseBudgetMs,
    'phaseBudgetMs',
    QUALIFICATION_PHASE_BUDGET_MS,
    QUALIFICATION_PHASE_BUDGET_MS
  )
  if (value.case !== 'discovery' && value.case !== 'declined-handover') {
    throw new QualificationAdmissionError('manifest.case', 'manifest.case')
  }
  const qualCase = value.case as QualificationCase
  assertPlainObject(value.source, 'source')
  assertExactKeys(value.source, ['commit', 'entryId'], 'source')
  const commit = requiredString(value.source.commit, 'source.commit')
  if (!COMMIT_RE.test(commit)) {
    throw new QualificationAdmissionError('source.commit', 'source.commit')
  }
  if (value.source.entryId !== QUALIFICATION_ENTRY_ID) {
    throw new QualificationAdmissionError('source.entryId', 'source.entryId')
  }
  assertPlainObject(value.package, 'package')
  assertExactKeys(value.package, ['candidateSha256', 'legacySha256', 'protocolVersions'], 'package')
  const candidateSha256 = requiredString(value.package.candidateSha256, 'package.candidateSha256')
  const legacySha256 = requiredString(value.package.legacySha256, 'package.legacySha256')
  if (!SHA256_RE.test(candidateSha256) || !SHA256_RE.test(legacySha256)) {
    throw new QualificationAdmissionError('package.hash', 'package.hash')
  }
  assertPlainObject(value.package.protocolVersions, 'package.protocolVersions')
  assertExactKeys(value.package.protocolVersions, ['legacy', 'current'], 'package.protocolVersions')
  const legacyProtocol = requiredFiniteInt(
    value.package.protocolVersions.legacy,
    'package.protocolVersions.legacy',
    1,
    10_000
  )
  const currentProtocol = requiredFiniteInt(
    value.package.protocolVersions.current,
    'package.protocolVersions.current',
    1,
    10_000
  )
  assertPlainObject(value.root, 'root')
  assertExactKeys(value.root, ['path'], 'root')
  const rootPath = requiredString(value.root.path, 'root.path')
  if (!isAbsolute(rootPath)) {
    throw new QualificationAdmissionError('root.path', 'root.path')
  }
  assertPlainObject(value.paths, 'paths')
  assertExactKeys(value.paths, ['runtimeDir', 'historyDir', 'logDir'], 'paths')
  const runtimeDir = requiredString(value.paths.runtimeDir, 'paths.runtimeDir')
  const historyDir = requiredString(value.paths.historyDir, 'paths.historyDir')
  const logDir = requiredString(value.paths.logDir, 'paths.logDir')
  for (const [code, dir] of [
    ['paths.runtimeDir', runtimeDir],
    ['paths.historyDir', historyDir],
    ['paths.logDir', logDir]
  ] as const) {
    if (!RELATIVE_DIR_RE.test(dir)) {
      throw new QualificationAdmissionError(code, code)
    }
  }
  assertPlainObject(value.endpoints, 'endpoints')
  assertExactKeys(value.endpoints, ['legacy', 'current'], 'endpoints')
  const legacy = parseEndpoint(value.endpoints.legacy, 'endpoints.legacy')
  if (legacy.protocolVersion !== legacyProtocol) {
    throw new QualificationAdmissionError('endpoints.legacy.protocolVersion', 'endpoints.legacy.protocolVersion')
  }
  let current: QualificationEndpointSpec | null = null
  if (value.endpoints.current !== null) {
    current = parseEndpoint(value.endpoints.current, 'endpoints.current')
    if (current.protocolVersion !== currentProtocol) {
      throw new QualificationAdmissionError('endpoints.current.protocolVersion', 'endpoints.current.protocolVersion')
    }
    if (current.protocolVersion === legacy.protocolVersion || current.socketName === legacy.socketName) {
      throw new QualificationAdmissionError('endpoints_not_distinct', 'endpoints_not_distinct')
    }
  }
  if (qualCase === 'discovery' && current !== null) {
    throw new QualificationAdmissionError(
      'discovery_must_omit_current_endpoint',
      'discovery_must_omit_current_endpoint'
    )
  }
  if (qualCase === 'declined-handover' && current === null) {
    throw new QualificationAdmissionError(
      'declined_handover_requires_current_endpoint',
      'declined_handover_requires_current_endpoint'
    )
  }
  assertPlainObject(value.session, 'session')
  assertExactKeys(value.session, ['sessionId', 'incarnationId', 'pid', 'startTicks', 'ptyPath'], 'session')
  const sessionId = requiredString(value.session.sessionId, 'session.sessionId')
  const incarnationId = requiredString(value.session.incarnationId, 'session.incarnationId')
  if (incarnationId.length > 128) {
    throw new QualificationAdmissionError('session.incarnationId', 'session.incarnationId')
  }
  const pid = requiredFiniteInt(value.session.pid, 'session.pid', 1, 4_000_000_000)
  const startTicks = requiredString(value.session.startTicks, 'session.startTicks')
  if (!/^\d{1,20}$/.test(startTicks)) {
    throw new QualificationAdmissionError('session.startTicks', 'session.startTicks')
  }
  const ptyPath = requiredString(value.session.ptyPath, 'session.ptyPath')
  if (!PTS_RE.test(ptyPath)) {
    throw new QualificationAdmissionError('session.ptyPath', 'session.ptyPath')
  }
  const isolation = parseIsolation(value.isolation)
  return {
    schema: QUALIFICATION_MANIFEST_SCHEMA,
    runId,
    createdAtUnixMs,
    expiresAtUnixMs,
    phaseBudgetMs,
    case: qualCase,
    source: { commit, entryId: QUALIFICATION_ENTRY_ID },
    package: {
      candidateSha256,
      legacySha256,
      protocolVersions: { legacy: legacyProtocol, current: currentProtocol }
    },
    root: { path: rootPath },
    paths: { runtimeDir, historyDir, logDir },
    endpoints: { legacy, current },
    session: { sessionId, incarnationId, pid, startTicks, ptyPath },
    isolation
  }
}
