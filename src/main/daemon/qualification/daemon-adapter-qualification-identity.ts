import { readdir, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { parseLinuxStartTicks } from '../../orcad/instance-lock/parse-linux-start-ticks'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export type ProcessIdentity = {
  pid: number
  startTicks: string
  ptyPath: string
  sessionId: string
  incarnationId: string
}

export type ProcessIdentityObserver = (
  pid: number
) => Promise<Omit<ProcessIdentity, 'sessionId' | 'incarnationId'> | null>

export type ProcIdentityReader = {
  readFile: (path: string) => Promise<string>
  readdir: (path: string) => Promise<string[]>
  readlink: (path: string) => Promise<string>
}

const PTS_RE = /^\/dev\/pts\/\d+$/

const defaultProcReader: ProcIdentityReader = {
  readFile: (path) => readFile(path, 'utf8'),
  readdir,
  readlink
}

export function identitiesMatch(left: ProcessIdentity, right: ProcessIdentity): boolean {
  return (
    left.pid === right.pid &&
    left.startTicks === right.startTicks &&
    left.ptyPath === right.ptyPath &&
    left.sessionId === right.sessionId &&
    left.incarnationId === right.incarnationId
  )
}

export function assertIdentityMatch(
  observed: ProcessIdentity,
  expected: ProcessIdentity,
  code: string
): void {
  if (!identitiesMatch(observed, expected)) {
    throw new QualificationAdmissionError(code, code)
  }
}

export async function observeLinuxProcessIdentity(
  pid: number,
  procRoot = '/proc',
  reader: ProcIdentityReader = defaultProcReader
): Promise<Omit<ProcessIdentity, 'sessionId' | 'incarnationId'> | null> {
  const statPath = join(procRoot, String(pid), 'stat')
  let statLine: string
  try {
    statLine = await reader.readFile(statPath)
  } catch {
    return null
  }
  const startTicks = parseLinuxStartTicks(statLine)
  if (!startTicks) {
    return null
  }
  let names: string[]
  try {
    names = await reader.readdir(join(procRoot, String(pid), 'fd'))
  } catch {
    return null
  }
  const pts = new Set<string>()
  for (const name of names) {
    try {
      const target = await reader.readlink(join(procRoot, String(pid), 'fd', name))
      if (PTS_RE.test(target)) {
        pts.add(target)
      }
    } catch {
      // Descriptor may close while enumerating.
    }
  }
  if (pts.size !== 1) {
    return null
  }
  let statAfter: string
  try {
    statAfter = await reader.readFile(statPath)
  } catch {
    return null
  }
  const startTicksAfter = parseLinuxStartTicks(statAfter)
  if (startTicksAfter !== startTicks) {
    return null
  }
  return { pid, startTicks, ptyPath: [...pts][0]! }
}

export async function requireObservedIdentity(
  pid: number,
  sessionId: string,
  incarnationId: string,
  expected: ProcessIdentity,
  observer: ProcessIdentityObserver,
  code: string
): Promise<ProcessIdentity> {
  const observed = await observer(pid)
  if (!observed) {
    throw new QualificationAdmissionError('identity_unobserved', 'identity_unobserved')
  }
  const full: ProcessIdentity = { ...observed, sessionId, incarnationId }
  assertIdentityMatch(full, expected, code)
  return full
}
