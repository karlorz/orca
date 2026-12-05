import { safeStorage } from 'electron'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'

let withheldReason: string | null = null

const SAFE_STORAGE_SOURCE = 'safeStorage'

/** Withhold synchronous safeStorage calls after a probe finds an unreachable keychain, avoiding headless prompt hangs. */
export function withholdSafeStorage(reason: string): void {
  withheldReason ??= reason
}

export function safeStorageWithheldReason(): string | null {
  return withheldReason
}

export class SafeStorageWithheldError extends Error {
  constructor(reason: string) {
    super(`secrets_unavailable: ${reason}`)
    this.name = 'SafeStorageWithheldError'
  }
}

function withSafeStorageCall<T>(
  label: 'isEncryptionAvailable' | 'encryptString' | 'decryptString',
  run: () => T
): T {
  const startedAt = enterSyncCall(SAFE_STORAGE_SOURCE, label)
  try {
    return run()
  } finally {
    exitSyncCall(startedAt, SAFE_STORAGE_SOURCE, label)
  }
}

/** `safeStorage` behind the run-wide withhold; use this, never `electron.safeStorage`. */
export const guardedSafeStorage = {
  isEncryptionAvailable(): boolean {
    return withSafeStorageCall(
      'isEncryptionAvailable',
      () => withheldReason === null && safeStorage.isEncryptionAvailable()
    )
  },
  encryptString(plainText: string): Buffer {
    return withSafeStorageCall('encryptString', () => {
      if (withheldReason !== null) {
        throw new SafeStorageWithheldError(withheldReason)
      }
      return safeStorage.encryptString(plainText)
    })
  },
  decryptString(cipher: Buffer): string {
    return withSafeStorageCall('decryptString', () => {
      if (withheldReason !== null) {
        throw new SafeStorageWithheldError(withheldReason)
      }
      return safeStorage.decryptString(cipher)
    })
  }
}

export function resetSafeStorageWithheldForTests(): void {
  withheldReason = null
}
