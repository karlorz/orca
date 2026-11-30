import type { OwnMobileRelaySecurityState } from './own-mobile-relay-security-state'

export const RELAY_CLEANUP_INTERVAL_MS = 5 * 60 * 1000
export const RELAY_CLEANUP_BATCH_LIMIT = 256

export type OwnMobileRelayCleanupScheduler = {
  start: () => void
  stop: () => void
}

export function createOwnMobileRelayCleanupScheduler(options: {
  securityState: Pick<OwnMobileRelaySecurityState, 'cleanupExpired'>
  intervalMs?: number
  batchLimit?: number
}): OwnMobileRelayCleanupScheduler {
  const intervalMs = options.intervalMs ?? RELAY_CLEANUP_INTERVAL_MS
  const batchLimit = options.batchLimit ?? RELAY_CLEANUP_BATCH_LIMIT
  let timer: NodeJS.Timeout | null = null
  let stopped = false
  let started = false
  let nextDelay = intervalMs

  async function runCleanup(): Promise<void> {
    if (stopped) {
      return
    }
    try {
      const result = await options.securityState.cleanupExpired({ maxBatchSize: batchLimit })
      const deleted =
        result.expiredSessionsDeleted + result.expiredGrantsDeleted + result.expiredDevicesDeleted
      nextDelay = deleted > 0 ? intervalMs : Math.min(nextDelay * 2, intervalMs * 12)
    } catch {
      nextDelay = Math.min(nextDelay * 2, intervalMs * 12)
      process.stderr.write('[own-mobile-relay] cleanup-failure\n')
    } finally {
      if (!stopped) {
        timer = setTimeout(() => {
          timer = null
          void runCleanup()
        }, nextDelay)
        timer.unref?.()
      }
    }
  }

  return {
    start: () => {
      if (stopped || started) {
        return
      }
      started = true
      void runCleanup()
    },
    stop: () => {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
  }
}
