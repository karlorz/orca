import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  getRuntimeMetadataPath,
  type RuntimeMetadata
} from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { isProcessRunning } from '../../shared/runtime-pid-liveness'
import {
  siblingWellKnownUserDataPath,
  wellKnownOrcaUserDataPaths,
  type WellKnownOrcaUserDataPaths
} from '../../shared/well-known-orca-user-data-paths'

export function formatSiblingProfileRuntimeWarning(args: {
  siblingPath: string
  pid: number | null
  runtimeId?: string
}): string {
  const who = args.pid === null ? 'another process' : `pid ${args.pid}`
  const runtime = args.runtimeId ? ` (runtime ${args.runtimeId})` : ''
  return `[serve] Another Orca profile is already live as ${who}${runtime} under ${args.siblingPath}. Terminals belong to that runtime; pair clients to it.`
}

function isRuntimeMetadata(value: unknown): value is RuntimeMetadata {
  if (!value || typeof value !== 'object') {
    return false
  }
  const runtimeId = 'runtimeId' in value ? value.runtimeId : undefined
  const pid = 'pid' in value ? value.pid : undefined
  return typeof runtimeId === 'string' && typeof pid === 'number'
}

export async function readSiblingRuntimeMetadata(
  userDataPath: string
): Promise<RuntimeMetadata | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(getRuntimeMetadataPath(userDataPath), 'utf8'))
    return isRuntimeMetadata(parsed) ? parsed : null
  } catch {
    return null
  }
}

export async function warnIfSiblingProfileRuntimeLive(args: {
  thisUserDataPath: string
  wellKnown?: WellKnownOrcaUserDataPaths
  platform?: NodeJS.Platform
  homeDir?: string
  env?: NodeJS.ProcessEnv
  readMetadata?: (userDataPath: string) => RuntimeMetadata | null | Promise<RuntimeMetadata | null>
  isPidLive?: (pid: number | null | undefined) => boolean
  warn?: (line: string) => void
}): Promise<void> {
  const wellKnown =
    args.wellKnown ??
    wellKnownOrcaUserDataPaths(
      args.platform ?? process.platform,
      args.homeDir ?? homedir(),
      args.env ?? process.env
    )
  const sibling = siblingWellKnownUserDataPath(args.thisUserDataPath, wellKnown)
  if (!sibling) {
    return
  }
  const readMetadata = args.readMetadata ?? readSiblingRuntimeMetadata
  const metadata = await readMetadata(sibling)
  if (!metadata) {
    return
  }
  const isPidLive = args.isPidLive ?? isProcessRunning
  if (!isPidLive(metadata.pid)) {
    return
  }
  const warn = args.warn ?? ((line: string) => console.error(line))
  warn(
    formatSiblingProfileRuntimeWarning({
      siblingPath: sibling,
      pid: metadata.pid ?? null,
      runtimeId: metadata.runtimeId
    })
  )
}
