const GUID_RE = /^[0-9a-f]{32}$/
export const DBUS_AUTH_OK_MAX_BYTES = 256

export function parseDbusAuthOk(handshake: string): string {
  if (handshake.length > DBUS_AUTH_OK_MAX_BYTES) {
    throw new Error('D-Bus authentication rejected')
  }
  const end = handshake.indexOf('\r\n')
  if (end === -1) {
    throw new Error('D-Bus authentication rejected')
  }
  if (end + 2 !== handshake.length) {
    throw new Error('D-Bus authentication rejected')
  }
  const match = /^OK ([0-9a-f]{32})$/.exec(handshake.slice(0, end))
  if (!match || !GUID_RE.test(match[1]!)) {
    throw new Error('D-Bus authentication rejected')
  }
  return match[1]!
}
