import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ensureMainBlockingCallSlot,
  readMainBlockingCall,
  retireMainBlockingCallSlot
} from '../diagnostics/main-blocking-call-slot'
import { enterSyncCall, exitSyncCall, resetSyncCallsForTests } from '../diagnostics/main-sync-calls'

const storageMocks = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((value: string) => Buffer.from(`enc:${value}`, 'utf8')),
  decryptString: vi.fn((value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('enc:')) {
      throw new Error('corrupt')
    }
    return text.slice('enc:'.length)
  })
}))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: storageMocks.isEncryptionAvailable,
    encryptString: storageMocks.encryptString,
    decryptString: storageMocks.decryptString
  }
}))

import { safeStorage } from 'electron'
import {
  guardedSafeStorage,
  resetSafeStorageWithheldForTests,
  SafeStorageWithheldError,
  withholdSafeStorage
} from './safe-storage-availability'

afterEach(() => {
  resetSyncCallsForTests()
  retireMainBlockingCallSlot()
  resetSafeStorageWithheldForTests()
  storageMocks.isEncryptionAvailable.mockReset()
  storageMocks.isEncryptionAvailable.mockReturnValue(true)
  storageMocks.encryptString.mockReset()
  storageMocks.encryptString.mockImplementation((value: string) =>
    Buffer.from(`enc:${value}`, 'utf8')
  )
  storageMocks.decryptString.mockReset()
  storageMocks.decryptString.mockImplementation((value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('enc:')) {
      throw new Error('corrupt')
    }
    return text.slice('enc:'.length)
  })
})

describe('guardedSafeStorage blocking diagnostics', () => {
  beforeEach(() => {
    ensureMainBlockingCallSlot()
  })

  it('publishes isEncryptionAvailable then clears', () => {
    let during: ReturnType<typeof readMainBlockingCall> = null
    storageMocks.isEncryptionAvailable.mockImplementation(() => {
      during = readMainBlockingCall()
      return true
    })
    expect(guardedSafeStorage.isEncryptionAvailable()).toBe(true)
    expect(during).toEqual(
      expect.objectContaining({ source: 'safeStorage', label: 'isEncryptionAvailable' })
    )
    expect(readMainBlockingCall()).toBeNull()
  })

  it('publishes encryptString and decryptString labels without payload text', () => {
    let encryptDuring: ReturnType<typeof readMainBlockingCall> = null
    let decryptDuring: ReturnType<typeof readMainBlockingCall> = null
    storageMocks.encryptString.mockImplementation((value: string) => {
      encryptDuring = readMainBlockingCall()
      return Buffer.from(`enc:${value}`, 'utf8')
    })
    storageMocks.decryptString.mockImplementation((value: Buffer) => {
      decryptDuring = readMainBlockingCall()
      return value.toString('utf8').slice('enc:'.length)
    })
    const cipher = guardedSafeStorage.encryptString('secret-token')
    const plain = guardedSafeStorage.decryptString(cipher)
    expect(plain).toBe('secret-token')
    expect(encryptDuring).toEqual(
      expect.objectContaining({ source: 'safeStorage', label: 'encryptString' })
    )
    expect(decryptDuring).toEqual(
      expect.objectContaining({ source: 'safeStorage', label: 'decryptString' })
    )
    expect(JSON.stringify(encryptDuring)).not.toContain('secret-token')
    expect(JSON.stringify(decryptDuring)).not.toContain('secret-token')
    expect(readMainBlockingCall()).toBeNull()
  })

  it('rethrows the same electron error and restores a nested caller when decrypt throws', () => {
    const failure = new Error('keychain busy')
    const outer = enterSyncCall('fs.openSync', '/tmp/orca-test-outer')
    storageMocks.decryptString.mockImplementation(() => {
      throw failure
    })
    let thrown: unknown
    try {
      guardedSafeStorage.decryptString(Buffer.from('enc:x'))
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBe(failure)
    expect(readMainBlockingCall()?.source).toBe('fs.openSync')
    exitSyncCall(outer, 'fs.openSync', '/tmp/orca-test-outer')
    expect(readMainBlockingCall()).toBeNull()
  })

  it('clears the slot when electron throws at the top level', () => {
    storageMocks.decryptString.mockImplementation(() => {
      throw new Error('keychain busy')
    })
    expect(() => guardedSafeStorage.decryptString(Buffer.from('enc:x'))).toThrow('keychain busy')
    expect(readMainBlockingCall()).toBeNull()
  })

  it('calls electron.safeStorage as the receiver', () => {
    storageMocks.encryptString.mockImplementation(function (this: unknown, value: string) {
      expect(this).toBe(safeStorage)
      return Buffer.from(`enc:${value}`, 'utf8')
    })
    expect(guardedSafeStorage.encryptString('plain').toString('utf8')).toBe('enc:plain')
  })

  it('withholds encrypt, decrypt, and isEncryptionAvailable without calling electron', () => {
    withholdSafeStorage('the macOS keychain did not answer within 5 seconds')
    expect(guardedSafeStorage.isEncryptionAvailable()).toBe(false)
    expect(() => guardedSafeStorage.encryptString('plain')).toThrow(SafeStorageWithheldError)
    expect(() => guardedSafeStorage.decryptString(Buffer.from('enc:x'))).toThrow(
      SafeStorageWithheldError
    )
    expect(storageMocks.isEncryptionAvailable).not.toHaveBeenCalled()
    expect(storageMocks.encryptString).not.toHaveBeenCalled()
    expect(storageMocks.decryptString).not.toHaveBeenCalled()
    expect(readMainBlockingCall()).toBeNull()
  })
})

describe('guardedSafeStorage without a watchdog slot', () => {
  it('returns and throws the same way when no slot exists', () => {
    expect(readMainBlockingCall()).toBeNull()
    expect(guardedSafeStorage.isEncryptionAvailable()).toBe(true)
    expect(guardedSafeStorage.encryptString('a').toString('utf8')).toBe('enc:a')
    expect(guardedSafeStorage.decryptString(Buffer.from('enc:a'))).toBe('a')
    withholdSafeStorage('unreachable')
    expect(() => guardedSafeStorage.encryptString('a')).toThrow(SafeStorageWithheldError)
    expect(readMainBlockingCall()).toBeNull()
  })
})
