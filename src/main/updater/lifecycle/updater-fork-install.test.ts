import { beforeEach, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import type { UpdateInstallMode } from './updater-state'
import { UpdaterSetup } from './updater-setup'

const fakes = vi.hoisted(() => ({
  release: vi.fn(),
  handoff: vi.fn(() => false),
  feed: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  discover: vi.fn(async (): Promise<string | null> => 'v1.4.281-1'),
  span: { setAttribute: vi.fn(), addEvent: vi.fn(), fail: vi.fn() }
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.4.240-8', isPackaged: true },
  powerMonitor: {},
  net: {}
}))
vi.mock('../../observability/instrumentation', () => ({
  withUpdaterSpan: async (_options: unknown, run: (span: typeof fakes.span) => Promise<void>) =>
    run(fakes.span)
}))
vi.mock('../../startup/shell-environment/hydrate-shell-path', () => ({
  runWithLaunchPath: (run: () => void) => run()
}))
vi.mock('../../diagnostics/main-thread-churn-probe', () => ({
  writeMainThreadDiagnosticMarker: vi.fn()
}))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))
vi.mock('../serve-update-handoff', () => ({
  requestServeUpdateHandoff: fakes.handoff,
  failServeUpdateHandoff: vi.fn(),
  getServeUpdateHandoffFailure: () => null
}))
vi.mock('./updater-installer-session-release', () => ({
  releaseSessionsForInstaller: fakes.release,
  freezeWindowListForInstaller: vi.fn(),
  resumeWindowListAfterInstallerAbort: vi.fn()
}))
vi.mock('./serve-supervisor-install-park', () => ({
  commitServeSupervisorPark: async () => {},
  releaseServeSupervisorPark: async () => {}
}))
vi.mock('../update-install-exit-watchdog', () => ({
  armUpdateInstallExitWatchdog: vi.fn(),
  disarmUpdateInstallExitWatchdog: vi.fn()
}))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root',
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../linux-package/linux-package-downloaded-status', () => ({
  getRetainedLinuxPackageManualInstallStatus: () => null
}))
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: vi.fn(async () => null)
}))
vi.mock('../mac-install/updater-mac-install', () => ({
  markMacQuitAndInstallInFlight: vi.fn(),
  isMacInstallerReady: () => true,
  setMacInstallPreflightInProgress: vi.fn(),
  resetMacInstallState: vi.fn(),
  isMacInstallRequested: () => false,
  isWaitingForMacInstallerReadiness: () => false,
  deferMacQuitUntilInstallerReady: () => false,
  beginMacUpdateDownload: vi.fn()
}))
vi.mock('./electron-updater-proxy-session', () => ({
  prepareElectronUpdaterProxySession: vi.fn(),
  applyProxyToElectronUpdaterSession: vi.fn(async () => {}),
  handleElectronUpdaterProxyLogin: vi.fn()
}))
vi.mock('../../updater-prerelease-feed', async (original) => ({
  ...(await original<object>()),
  fetchNewerForkDesktopReleaseTag: fakes.discover
}))

class InstallOwner extends UpdaterSetup {
  readonly statuses: UpdateStatus[] = []
  configure(mode: UpdateInstallMode): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the updater methods exercised by these guarded paths are supplied; no native updater is loaded.
    this.autoUpdater = {
      setFeedURL: fakes.feed,
      downloadUpdate: fakes.download,
      quitAndInstall: fakes.install,
      autoInstallOnAppQuit: false
    } as unknown as ElectronAutoUpdater
    this.updateInstallMode = mode
    this.availableVersion = '1.4.281-1'
    this.currentStatus = { state: 'available', version: '1.4.281-1', changelog: null }
  }
  protected override sendToMainWindow(channel: string, status: UpdateStatus): void {
    if (channel === 'updater:status') {
      this.statuses.push(status)
    }
  }
  protected override async preflightMacInstall(): Promise<boolean> {
    return true
  }
  perform(): Promise<void> {
    return this.performQuitAndInstall('manual')
  }
  pin(): Promise<'ready' | 'not-available'> {
    this.markUpdateCheckLaunched(this.beginUpdateCheckAttempt())
    return this.pinDefaultReleaseFeed()
  }
  cancelCheck(): void {
    this.finishActiveUpdateCheckAttempt()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  fakes.handoff.mockReturnValue(false)
})

it('pins a concrete fork release on the current release-feed owner', async () => {
  const owner = new InstallOwner()
  owner.configure('interactive')
  try {
    expect(await owner.pin()).toBe('ready')
    expect(fakes.feed).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'generic',
        url: 'https://github.com/karlorz/orca/releases/download/v1.4.281-1'
      })
    )
  } finally {
    owner.cancelCheck()
  }
})

it('does not change the feed after the check that requested it was cancelled', async () => {
  const pending = Promise.withResolvers<string | null>()
  fakes.discover.mockReturnValueOnce(pending.promise)
  const owner = new InstallOwner()
  owner.configure('interactive')
  const pin = owner.pin()
  owner.cancelCheck()
  pending.resolve('v1.4.281-1')
  expect(await pin).toBe('not-available')
  expect(fakes.feed).not.toHaveBeenCalled()
})

it('refuses unsupported headless download and install while leaving the serving owner running', async () => {
  const owner = new InstallOwner()
  owner.configure('unsupported-headless-serve')
  owner.downloadUpdate()
  owner.quitAndInstall('manual')
  await owner.perform()
  expect(fakes.download).not.toHaveBeenCalled()
  expect(fakes.install).not.toHaveBeenCalled()
  expect(fakes.release).not.toHaveBeenCalled()
  expect(owner.isQuittingForUpdate()).toBe(false)
  expect(owner.getUpdateStatus()).toMatchObject({
    state: 'error',
    message: expect.stringContaining('Keep it running')
  })
})

it('keeps serving when supervised handoff persistence fails', async () => {
  const owner = new InstallOwner()
  owner.configure('supervised-headless-serve')
  await owner.perform()
  expect(fakes.handoff).toHaveBeenCalledWith('1.4.281-1')
  expect(fakes.install).not.toHaveBeenCalled()
  expect(fakes.release).not.toHaveBeenCalled()
  expect(owner.isQuittingForUpdate()).toBe(false)
  expect(owner.getUpdateStatus()).toMatchObject({
    state: 'error',
    message: expect.stringContaining('Orca remains running')
  })
})

it('still lets an interactive install invoke the native updater before releasing sessions', async () => {
  const owner = new InstallOwner()
  owner.configure('interactive')
  await owner.perform()
  expect(fakes.handoff).not.toHaveBeenCalled()
  expect(fakes.install).toHaveBeenCalledWith(false, true)
  expect(fakes.release).toHaveBeenCalledOnce()
  expect(fakes.install.mock.invocationCallOrder[0]).toBeLessThan(
    fakes.release.mock.invocationCallOrder[0]
  )
})
