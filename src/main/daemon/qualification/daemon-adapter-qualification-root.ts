import { lstat, realpath } from 'node:fs/promises'
import { join, posix, relative, sep } from 'node:path'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../endpoint/publication/daemon-private-file-modes'
import { SHORT_DAEMON_SOCKET_DIR_PREFIX } from '../endpoint/publication/daemon-socket-endpoint-path'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import type { QualificationManifest } from './daemon-adapter-qualification-types'

export type ValidatedQualificationRoot = {
  root: string
  runtimeDir: string
  historyDir: string
  logDir: string
  legacySocketPath: string
  legacyTokenPath: string
  legacyPidPath: string
  currentSocketPath: string | null
  currentTokenPath: string | null
  currentPidPath: string | null
}

const OWNER_ONLY_DIR_MASK = 0o077
const OWNER_ONLY_FILE_MASK = 0o177

async function assertOwnedPrivateDir(path: string, uid: number, code: string): Promise<void> {
  let st
  try {
    st = await lstat(path)
  } catch {
    throw new QualificationAdmissionError(code, `${code}_missing`)
  }
  if (st.isSymbolicLink()) {
    throw new QualificationAdmissionError(code, `${code}_symlink`)
  }
  if (!st.isDirectory()) {
    throw new QualificationAdmissionError(code, `${code}_not_directory`)
  }
  if (st.uid !== uid) {
    throw new QualificationAdmissionError(code, `${code}_uid`)
  }
  if ((st.mode & OWNER_ONLY_DIR_MASK) !== 0) {
    throw new QualificationAdmissionError(code, `${code}_mode`)
  }
  if ((st.mode & 0o700) !== PRIVATE_DIR_MODE) {
    throw new QualificationAdmissionError(code, `${code}_mode`)
  }
  const resolved = await realpath(path)
  if (resolved !== path) {
    throw new QualificationAdmissionError(code, `${code}_not_canonical`)
  }
}

async function assertOwnedPrivateFile(path: string, uid: number, code: string): Promise<void> {
  let st
  try {
    st = await lstat(path)
  } catch {
    throw new QualificationAdmissionError(code, `${code}_missing`)
  }
  if (st.isSymbolicLink()) {
    throw new QualificationAdmissionError(code, `${code}_symlink`)
  }
  if (!st.isFile()) {
    throw new QualificationAdmissionError(code, `${code}_not_file`)
  }
  if (st.uid !== uid) {
    throw new QualificationAdmissionError(code, `${code}_uid`)
  }
  if ((st.mode & OWNER_ONLY_FILE_MASK) !== 0) {
    throw new QualificationAdmissionError(code, `${code}_mode`)
  }
  if ((st.mode & 0o600) !== PRIVATE_FILE_MODE) {
    throw new QualificationAdmissionError(code, `${code}_mode`)
  }
  const resolved = await realpath(path)
  if (resolved !== path) {
    throw new QualificationAdmissionError(code, `${code}_not_canonical`)
  }
}

async function assertOwnedSocket(path: string, uid: number, code: string): Promise<void> {
  if (path.startsWith(SHORT_DAEMON_SOCKET_DIR_PREFIX)) {
    throw new QualificationAdmissionError(code, `${code}_relocated`)
  }
  if (!unixSocketPathFits(path, 'linux')) {
    throw new QualificationAdmissionError(code, `${code}_too_long`)
  }
  let st
  try {
    st = await lstat(path)
  } catch {
    throw new QualificationAdmissionError(code, `${code}_missing`)
  }
  if (st.isSymbolicLink()) {
    throw new QualificationAdmissionError(code, `${code}_symlink`)
  }
  if (!st.isSocket()) {
    throw new QualificationAdmissionError(code, `${code}_not_socket`)
  }
  if (st.uid !== uid) {
    throw new QualificationAdmissionError(code, `${code}_uid`)
  }
}

function assertBeneathRoot(root: string, candidate: string, code: string): void {
  if (candidate === root) {
    return
  }
  const rel = relative(root, candidate)
  if (rel === '' || rel.startsWith(`..${sep}`) || rel === '..' || posix.isAbsolute(rel)) {
    throw new QualificationAdmissionError(code, `${code}_escape`)
  }
}

/** Consumer checks only; producer exclusivity is controller-declared, not proven here. Path lstat/realpath is not race-free. */
export async function validateQualificationRoot(
  manifest: QualificationManifest,
  uid: number | undefined
): Promise<ValidatedQualificationRoot> {
  if (uid === undefined) {
    throw new QualificationAdmissionError('uid_unavailable', 'uid_unavailable')
  }
  const root = manifest.root.path
  await assertOwnedPrivateDir(root, uid, 'root')
  const runtimeDir = join(root, manifest.paths.runtimeDir)
  const historyDir = join(root, manifest.paths.historyDir)
  const logDir = join(root, manifest.paths.logDir)
  assertBeneathRoot(root, runtimeDir, 'runtimeDir')
  assertBeneathRoot(root, historyDir, 'historyDir')
  assertBeneathRoot(root, logDir, 'logDir')
  await assertOwnedPrivateDir(runtimeDir, uid, 'runtimeDir')
  await assertOwnedPrivateDir(historyDir, uid, 'historyDir')
  await assertOwnedPrivateDir(logDir, uid, 'logDir')

  const legacySocketPath = join(runtimeDir, manifest.endpoints.legacy.socketName)
  const legacyTokenPath = join(runtimeDir, manifest.endpoints.legacy.tokenName)
  const legacyPidPath = join(runtimeDir, manifest.endpoints.legacy.pidName)
  assertBeneathRoot(root, legacySocketPath, 'legacySocket')
  assertBeneathRoot(root, legacyTokenPath, 'legacyToken')
  assertBeneathRoot(root, legacyPidPath, 'legacyPid')
  await assertOwnedSocket(legacySocketPath, uid, 'legacySocket')
  await assertOwnedPrivateFile(legacyTokenPath, uid, 'legacyToken')
  await assertOwnedPrivateFile(legacyPidPath, uid, 'legacyPid')

  let currentSocketPath: string | null = null
  let currentTokenPath: string | null = null
  let currentPidPath: string | null = null
  if (manifest.endpoints.current) {
    currentSocketPath = join(runtimeDir, manifest.endpoints.current.socketName)
    currentTokenPath = join(runtimeDir, manifest.endpoints.current.tokenName)
    currentPidPath = join(runtimeDir, manifest.endpoints.current.pidName)
    assertBeneathRoot(root, currentSocketPath, 'currentSocket')
    assertBeneathRoot(root, currentTokenPath, 'currentToken')
    assertBeneathRoot(root, currentPidPath, 'currentPid')
    await assertOwnedSocket(currentSocketPath, uid, 'currentSocket')
    await assertOwnedPrivateFile(currentTokenPath, uid, 'currentToken')
    await assertOwnedPrivateFile(currentPidPath, uid, 'currentPid')
  }

  return {
    root,
    runtimeDir,
    historyDir,
    logDir,
    legacySocketPath,
    legacyTokenPath,
    legacyPidPath,
    currentSocketPath,
    currentTokenPath,
    currentPidPath
  }
}
