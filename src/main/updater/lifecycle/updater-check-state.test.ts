import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { UpdaterCheckState } from './updater-check-state'
import { UPDATE_CHECK_SILENT_SETTLE_DELAY_MS } from './updater-state'

const retained = vi.hoisted((): { status: UpdateStatus | null } => ({ status: null }))
vi.mock('../linux-package/linux-package-downloaded-status', () => ({
  getRetainedLinuxPackageManualInstallStatus: () => retained.status
}))
vi.mock('../mac-install/updater-mac-install', () => ({ isMacInstallerReady: () => false }))
vi.mock('../../diagnostics/main-thread-churn-probe', () => ({
  writeMainThreadDiagnosticMarker: vi.fn()
}))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))

class CheckOwner extends UpdaterCheckState {
  readonly statuses: UpdateStatus[] = []
  readonly completed = vi.fn()
  readonly scheduled = vi.fn()
  protected override sendToMainWindow(channel: string, status: UpdateStatus): void {
    if (channel === 'updater:status') {
      this.statuses.push(status)
    }
  }
  protected consumeMissingManifestPrereleaseFallbackResult() {
    return null
  }
  protected recordCompletedUpdateCheck(): void {
    this.completed()
  }
  protected async sendCheckFailureStatus(message: string): Promise<void> {
    this.sendSettledCheckStatus({ state: 'error', message })
  }
  protected scheduleAutomaticUpdateCheck(delay: number): void {
    this.scheduled(delay)
  }
  protected checkForUpdatesFromMenu(): void {}
  startManual(): number {
    this.userInitiatedCheck = true
    const attempt = this.beginUpdateCheckAttempt()
    this.currentStatus = { state: 'checking', userInitiated: true }
    this.markUpdateCheckLaunched(attempt)
    return attempt
  }
  resolve(attempt: number, value?: unknown): void {
    this.handleSettledUpdateCheckPromise(attempt, value)
  }
  admitEvent(): boolean {
    return this.markUpdateCheckEventAttempt()
  }
  pendingOffer(attempt: number): void {
    this.markUpdateAvailableEventPending(attempt)
  }
  fail(message: string): void {
    this.sendSettledCheckStatus({ state: 'error', message })
  }
  source(): string {
    return this.activeUpdateSource
  }
  selectLocalSource(): void {
    this.activeUpdateSource = 'local'
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  retained.status = null
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('settles a silent manual check and rejects late events from that attempt', async () => {
  const owner = new CheckOwner()
  owner.resolve(owner.startManual())
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_SILENT_SETTLE_DELAY_MS - 1)
  expect(owner.statuses).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(owner.statuses).toEqual([{ state: 'not-available', userInitiated: true }])
  expect(owner.completed).toHaveBeenCalledOnce()
  expect(owner.admitEvent()).toBe(false)
})

it('does not let an old promise settle a newer check', async () => {
  const owner = new CheckOwner()
  const old = owner.startManual()
  const current = owner.startManual()
  owner.resolve(old)
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_SILENT_SETTLE_DELAY_MS)
  expect(owner.statuses).toEqual([])
  expect(owner.admitEvent()).toBe(true)
  owner.resolve(current)
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_SILENT_SETTLE_DELAY_MS)
  expect(owner.statuses).toHaveLength(1)
})

it('keeps an admitted offer pending while its release details are loading', async () => {
  const owner = new CheckOwner()
  const attempt = owner.startManual()
  owner.pendingOffer(attempt)
  owner.resolve(attempt)
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_SILENT_SETTLE_DELAY_MS)
  expect(owner.statuses).toEqual([])
  expect(owner.admitEvent()).toBe(true)
})

it('retains Linux manual install recovery after both no-update and failure', async () => {
  retained.status = {
    state: 'error',
    message: 'Install the downloaded package',
    recovery: {
      kind: 'linux-package-install',
      packageType: 'deb',
      reason: 'manual-install-required',
      version: '1.4.281-0'
    }
  }
  const owner = new CheckOwner()
  owner.resolve(owner.startManual())
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_SILENT_SETTLE_DELAY_MS)
  expect(owner.statuses).toEqual([retained.status])
  owner.fail('feed unavailable')
  expect(owner.statuses).toEqual([retained.status])
})

it('restores release routing and reports an inactive updater truthfully', () => {
  const owner = new CheckOwner()
  const attempt = owner.startManual()
  owner.selectLocalSource()
  owner.resolve(attempt, null)
  expect(owner.source()).toBe('release')
  expect(owner.statuses[0]).toMatchObject({
    state: 'error',
    message: expect.stringContaining('inactive')
  })
  expect(owner.admitEvent()).toBe(false)
})
