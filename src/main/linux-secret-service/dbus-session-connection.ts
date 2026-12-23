import { DbusConnection } from './dbus-connection'
import { isSocketBefore, sessionBusSocketPaths } from './session-bus-environment'

export {
  DBUS_DAEMON,
  DbusConnection,
  DbusError,
  type DbusCall,
  type DbusOpenOptions
} from './dbus-connection'

export type DbusSessionConnection = DbusConnection

export const DbusSessionConnection = {
  open(socketPath: string, timeoutMs: number): Promise<DbusConnection> {
    const uid = process.getuid?.()
    if (uid === undefined) {
      return Promise.reject(new Error('D-Bus EXTERNAL uid unavailable'))
    }
    return DbusConnection.open({
      socketPath,
      timeoutMs,
      uid,
      allowStartService: true
    })
  }
}

/** Connects to the first reachable session-bus address before `deadline` (ms since epoch), or returns null. */
export async function openSessionBus(
  deadline: number,
  env: NodeJS.ProcessEnv = process.env
): Promise<DbusConnection | null> {
  for (const path of sessionBusSocketPaths(env)) {
    const status = path.startsWith('\0') ? 'ok' : await isSocketBefore(path, deadline)
    if (status === 'expired') {
      return null
    }
    const remainingMs = deadline - Date.now()
    if (status === 'missing' || remainingMs <= 0) {
      if (remainingMs <= 0) {
        return null
      }
      continue
    }
    const connection = await DbusSessionConnection.open(path, remainingMs).catch(() => null)
    if (connection) {
      return connection
    }
  }
  return null
}
