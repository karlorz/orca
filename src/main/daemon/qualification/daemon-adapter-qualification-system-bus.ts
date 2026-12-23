import { DbusConnection, DbusError, type DbusCall } from '../../linux-secret-service/dbus-connection'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

const ALLOWED_BUS_ERRORS = new Set([
  'org.freedesktop.DBus.Error.NoReply',
  'org.freedesktop.DBus.Error.AccessDenied',
  'org.freedesktop.DBus.Error.NameHasNoOwner',
  'org.freedesktop.DBus.Error.ServiceUnknown',
  'org.freedesktop.DBus.Error.Disconnected'
])

export function systemBusUnavailableReason(error: unknown): string {
  if (error instanceof DbusError && ALLOWED_BUS_ERRORS.has(error.errorName)) {
    return `system_bus_unavailable:${error.errorName}`
  }
  return 'system_bus_unavailable'
}

export const SYSTEM_BUS_SOCKET = '/run/dbus/system_bus_socket'
export const SYSTEMD_DESTINATION = 'org.freedesktop.systemd1'
export const SYSTEMD_MANAGER_PATH = '/org/freedesktop/systemd1'
export const SYSTEMD_MANAGER_IFACE = 'org.freedesktop.systemd1.Manager'
export const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
export const SYSTEMD_UNIT_IFACE = 'org.freedesktop.systemd1.Unit'
export const SYSTEMD_SERVICE_IFACE = 'org.freedesktop.systemd1.Service'

export type ManagerCall = (call: DbusCall) => Promise<unknown[]>

export async function openSystemManagerBus(options: {
  uid: number
  timeoutMs: number
  connect?: (opts: {
    socketPath: string
    timeoutMs: number
    uid: number
    allowStartService: false
  }) => Promise<{ call: ManagerCall; close: () => void }>
}): Promise<{ call: ManagerCall; close: () => void }> {
  if (options.connect) {
    return options.connect({
      socketPath: SYSTEM_BUS_SOCKET,
      timeoutMs: options.timeoutMs,
      uid: options.uid,
      allowStartService: false
    })
  }
  let connection: DbusConnection
  try {
    connection = await DbusConnection.open({
      socketPath: SYSTEM_BUS_SOCKET,
      timeoutMs: options.timeoutMs,
      uid: options.uid,
      allowStartService: false
    })
  } catch (error) {
    throw new QualificationAdmissionError('system_bus_unavailable', systemBusUnavailableReason(error))
  }
  return {
    call: (call) => connection.call({ ...call, noAutoStart: true }),
    close: () => connection.close()
  }
}

export function systemdManagerCall(
  member: string,
  signature: string,
  body: unknown[]
): DbusCall {
  return {
    destination: SYSTEMD_DESTINATION,
    path: SYSTEMD_MANAGER_PATH,
    interface: SYSTEMD_MANAGER_IFACE,
    member,
    signature,
    body,
    noAutoStart: true
  }
}

export function systemdPropertyGet(unitPath: string, iface: string, property: string): DbusCall {
  return {
    destination: SYSTEMD_DESTINATION,
    path: unitPath,
    interface: DBUS_PROPERTIES_IFACE,
    member: 'Get',
    signature: 'ss',
    body: [iface, property],
    noAutoStart: true
  }
}
