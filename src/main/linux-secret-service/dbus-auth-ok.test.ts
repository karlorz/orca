import { expect, it } from 'vitest'
import { parseDbusAuthOk } from './dbus-auth-ok'

it('accepts an exact OK guid line and rejects extra or malformed handshake data', () => {
  expect(parseDbusAuthOk('OK 0123456789abcdef0123456789abcdef\r\n')).toBe(
    '0123456789abcdef0123456789abcdef'
  )
  expect(() => parseDbusAuthOk('OK 0123456789abcdef0123456789abcdef\r\nNEGOTIATE_UNIX_FD\r\n')).toThrow()
  expect(() => parseDbusAuthOk('OK not-a-guid\r\n')).toThrow()
  expect(() => parseDbusAuthOk('REJECTED\r\n')).toThrow()
  expect(() => parseDbusAuthOk(`OK ${'a'.repeat(32)}\r\n${'x'.repeat(300)}`)).toThrow()
})
