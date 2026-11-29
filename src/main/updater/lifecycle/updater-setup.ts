import { getServeUpdateHandoffFailure } from '../serve-update-handoff'
import type { UpdaterSetupOptions } from './updater-setup-options'
export type { UpdaterSetupOptions } from './updater-setup-options'
import { resolveAppImageGenerationOfExecutable } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import { resolveEnsureManagedHomeAppImage } from '../../linux-home-update-policy'
import { app, powerMonitor } from 'electron'
import type { BrowserWindow } from 'electron'
import type { ReleaseBuild, ReleaseChannel } from '../../../shared/updater/release-channel'
import type { ReleaseBuildListOptions } from '../releases/updater-release-build-cache'
import {
  managesUpdates,
  requiredMinimumVersion,
  sameTeamUpdatePolicy
} from '../releases/updater-release-policy'
import type {
  LinuxPackageInstallInstructions,
  UpdateCheckOptions,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  getLinuxPackageType,
  getLinuxPackageTypeAsync
} from '../linux-package/linux-update-package-type'
import { createUpdaterDiagnosticLogger } from '../linux-package/linux-package-install-diagnostic'
import { registerAutoUpdaterHandlers } from '../updater-events'
import { KARLORZ_FORK_RELEASE_FEED, selectReleaseFeed } from '../../updater-prerelease-feed'
import { AUTO_UPDATE_CHECK_INTERVAL_MS, TEAM_POLICY_CHECK_RETRY_MS } from './updater-state'
import { UpdaterSetupConfiguration } from './updater-setup-configuration'
import { sameTeamUpdateRestartScope } from './team-update-restart-record'
import { configureMacShipItScheduling } from '../mac-install/macos-shipit-scheduling'
import { handleElectronUpdaterProxyLogin } from './electron-updater-proxy-session'
import { resolveWindowsUpdateInstallDirectory } from './windows-update-install-directory'
import type { UpdateInstallMode, UpdateInstallTrigger } from './updater-state'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

export class UpdaterSetup extends UpdaterSetupConfiguration {
  checkForUpdates(): void {
    this.checkForUpdatesInBackground()
  }

  checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    super.checkForUpdatesFromMenu(options)
  }

  downloadUpdate(automatic = false): void {
    super.downloadUpdate(automatic)
  }

  override quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): void {
    super.quitAndInstall(trigger, isCurrentTeamRestart)
  }

  isQuittingForUpdate(): boolean {
    return super.isQuittingForUpdate()
  }

  getUpdateStatus(): UpdateStatus {
    return super.getUpdateStatus()
  }

  getRemoteServerUpdateSupport(): RemoteServerUpdateSupport {
    return super.getRemoteServerUpdateSupport()
  }

  getRemoteServerUpdaterSnapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    return super.getRemoteServerUpdaterSnapshot(runtimeId)
  }

  checkForRemoteServerUpdate(
    runtimeId: string,
    options?: UpdateCheckOptions
  ): RemoteServerUpdaterSnapshot {
    return super.checkForRemoteServerUpdate(runtimeId, options)
  }

  downloadRemoteServerUpdate(runtimeId: string): RemoteServerUpdaterSnapshot {
    return super.downloadRemoteServerUpdate(runtimeId)
  }

  installRemoteServerUpdate(runtimeId: string): RemoteServerUpdateInstallResult {
    return super.installRemoteServerUpdate(runtimeId)
  }

  resolveUpdateInstallMode(isServeMode: boolean): UpdateInstallMode {
    return super.resolveUpdateInstallMode(isServeMode)
  }

  async getLinuxPackageInstallInstructions(): Promise<LinuxPackageInstallInstructions> {
    return super.getLinuxPackageInstallInstructions()
  }

  async showLinuxPackage(): Promise<void> {
    return super.showLinuxPackage()
  }

  async listAvailableReleaseBuilds(
    channel: ReleaseChannel,
    options?: ReleaseBuildListOptions
  ): Promise<ReleaseBuild[]> {
    return super.listAvailableReleaseBuilds(channel, options)
  }

  dismissNudge(): void {
    super.dismissNudge()
  }

  dismissAvailableUpdate(): void {
    super.dismissAvailableUpdate()
  }

  setupAutoUpdater(mainWindow: BrowserWindow | null, opts?: UpdaterSetupOptions): void {
    this.configureSetupOptions(mainWindow, opts, getServeUpdateHandoffFailure())

    if (!app.isPackaged) {
      return
    }

    void this.setupPackagedAutoUpdater(opts).catch((error) =>
      this.sendErrorStatus(String(error), true)
    )
  }

  private async setupPackagedAutoUpdater(opts?: UpdaterSetupOptions): Promise<void> {
    const homeImage =
      process.platform === 'linux' &&
      (process.env.ORCA_HOME_INSTALL_MANAGED === '1' ||
        resolveAppImageGenerationOfExecutable(process.execPath))
        ? await resolveEnsureManagedHomeAppImage({
            platform: process.platform,
            architecture: process.arch,
            packageType: await getLinuxPackageTypeAsync(),
            managed: process.env.ORCA_HOME_INSTALL_MANAGED,
            appImagePath: process.env.APPIMAGE,
            homeDirectory: app.getPath('home'),
            execPath: process.execPath
          })
        : null
    this.homeInstallManaged = homeImage !== null
    if (homeImage) {
      if (this.homeAppImageUpdater) {
        return
      }
      void import('../../home-appimage-runtime')
        .then(({ createHomeAppImageUpdater, relaunchHomeAppImage }) => {
          this.homeAppImageUpdater = createHomeAppImageUpdater(homeImage, {
            sendStatus: (status) => this.sendStatus(status),
            recordCheck: () => this.recordCompletedUpdateCheck(),
            restartAborted: () => {
              this.quittingForUpdate = false
              this.sendToMainWindow('updater:quitAndInstallAborted')
            },
            prepareRestart: async () => {
              this.quittingForUpdate = true
              await this.runBeforeUpdateQuitCleanup()
            },
            restart: async () => relaunchHomeAppImage(homeImage)
          })
          void this.homeAppImageUpdater.check()
          this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
        })
        .catch((error) => this.sendErrorStatus(String(error), true))
      return
    }

    const autoUpdater = this.getAutoUpdater()
    configureMacShipItScheduling()
    // Start automatic downloads after Orca publishes the offer and finishes release checks.
    autoUpdater.autoDownload = false
    if (this.activeUpdateSource === 'release') {
      autoUpdater.allowDowngrade = false
      autoUpdater.disableDifferentialDownload = false
    }
    // Implicit quit install requires interactive mode and an explicit non-root/AppImage marker; serve requires handoff.
    this.implicitInstallOnQuit =
      this.updateInstallMode === 'interactive' && getLinuxPackageType() === 'non-root'
    autoUpdater.autoInstallOnAppQuit = false
    this.applyTeamPolicyBeforeQuit()
    // MacUpdater ignores quitAndInstall arguments; only the surviving CLI supervisor may relaunch serve.
    autoUpdater.autoRunAppAfterInstall = this.updateInstallMode === 'interactive'
    // Keep native updater diagnostics visible through local logging.
    autoUpdater.logger = createUpdaterDiagnosticLogger() as never
    const installDirectory = resolveWindowsUpdateInstallDirectory(
      process.platform,
      process.execPath
    )
    if (installDirectory) {
      // NsisUpdater reads installDirectory, which the cross-platform AppUpdater type omits.
      Object.assign(autoUpdater, { installDirectory })
    }

    // Security: never re-add a verifyUpdateCodeSignature override — a no-op disables electron-updater's built-in Authenticode check and accepts any installer.
    if (
      this.activeUpdateSource === 'release' &&
      selectReleaseFeed(app.getVersion()) !== KARLORZ_FORK_RELEASE_FEED
    ) {
      autoUpdater.setFeedURL(
        getGenericUpdateFeedOptions('https://github.com/stablyai/orca/releases/latest/download')
      )
    }
    if (this.autoUpdaterInitialized) {
      return
    }
    this.autoUpdaterInitialized = true
    autoUpdater.on('login', handleElectronUpdaterProxyLogin)

    let previousPolicy = this.getTeamUpdatePolicy?.()
    let previousScope = this.teamRestartOptions?.scope()
    opts?.onTeamUpdatePolicyChanged?.(() => {
      const next = this.getTeamUpdatePolicy?.()
      const nextScope = this.teamRestartOptions?.scope()
      const checkNeeded =
        (managesUpdates(previousPolicy) || managesUpdates(next)) &&
        (!sameTeamUpdatePolicy(previousPolicy, next) ||
          !sameTeamUpdateRestartScope(previousScope, nextScope))
      previousPolicy = next
      previousScope = nextScope
      if (!checkNeeded || this.invalidateTeamRestart()) {
        return
      }
      this.teamPolicyCheckPending = true
      if (!this.runBackgroundUpdateCheck()) {
        this.scheduleAutomaticUpdateCheck(TEAM_POLICY_CHECK_RETRY_MS)
      }
    })

    registerAutoUpdaterHandlers({
      autoUpdater,
      clearBackgroundCheckLaunchPending: () => this.clearBackgroundCheckLaunchPending(),
      clearAvailableUpdateContext: () => this.clearAvailableUpdateContext(),
      consumeMissingManifestPrereleaseFallbackResult: () =>
        this.consumeMissingManifestPrereleaseFallbackResult(),
      getPublishingWindowLastGoodCheck: () => this.getPublishingWindowLastGoodCheck(),
      getMissingManifestPrereleaseFallbackUserInitiated: () =>
        this.getMissingManifestPrereleaseFallbackUserInitiated(),
      getCurrentStatus: () => this.currentStatus,
      getActiveUpdateCheckEventAttemptId: () => this.getActiveUpdateCheckEventAttemptId(),
      getKnownReleaseUrl: () => this.getKnownReleaseUrl(),
      getPendingInstallVersion: () => this.getPendingInstallVersion(),
      getUserInitiatedCheck: () => this.userInitiatedCheck,
      handleQuitAndInstallFailure: (error) => this.handleQuitAndInstallFailure(error),
      isQuitAndInstallHandoffActive: () => this.isQuitAndInstallHandoffActive(),
      hasInstallableDownloadedVersion: () => this.hasInstallableDownloadedVersion(),
      isLocalBuildCheck: () => this.activeUpdateSource === 'local',
      // Explicit pinned jumps may target versions older than the running build.
      isPinnedBuildCheck: () => this.isPinnedBuildActive,
      shouldHandleUpdaterErrorEvent: () => this.shouldHandleUpdaterErrorEvent(),
      clearUpdateAvailableEventPending: (attemptId) =>
        this.clearUpdateAvailableEventPending(attemptId),
      isActiveUpdateCheckAttempt: (attemptId) => this.isActiveUpdateCheckAttempt(attemptId),
      markUpdateCheckEventAttempt: () => this.markUpdateCheckEventAttempt(),
      markUpdateAvailableEventPending: (attemptId) =>
        this.markUpdateAvailableEventPending(attemptId),
      markMissingManifestPrereleaseFallbackChecking: () =>
        this.markMissingManifestPrereleaseFallbackChecking(),
      performQuitAndInstall: () => this.performRecordedInstall('manual'),
      commitStagedMacInstall: () => this.commitStagedMacInstall(),
      finishMacStaging: () => this.finishMacStaging(),
      failMacStaging: (error) => {
        this.finishMacStaging()
        this.failMacStaging(error)
      },
      isAwaitingMacStaging: () => this.isAwaitingMacStaging(),
      isMacStagingDeferredToInstall: () => this.isMacStagingDeferredToInstall(),
      shouldAcceptDownloadedUpdate: (version, obsolete) =>
        this.shouldAcceptDownloadedUpdate(version, obsolete),
      watchMacStaging: (version) => this.watchMacStaging(version),
      shouldDeferMacQuitForInstall: () => this.updateInstallMode === 'interactive',
      recordCompletedUpdateCheck: () => this.recordCompletedUpdateCheck(),
      restoreReleaseUpdateSource: () => this.restoreReleaseUpdateSource(),
      sendCheckFailureStatus: (message, userInitiated, source, sourceError) =>
        this.sendCheckFailureStatus(message, userInitiated, source, sourceError),
      sendErrorStatus: (message, userInitiated) => this.sendErrorStatus(message, userInitiated),
      sendStatus: (status) => this.publishDownloadStatus(status),
      publishUpdateOffer: (status, options) => this.publishUpdateOffer(status, options),
      scheduleAutomaticUpdateCheck: (delayMs) => this.scheduleAutomaticUpdateCheck(delayMs),
      shouldSuppressMissingManifestPrereleaseFallbackEvent: (message, error) =>
        this.shouldSuppressMissingManifestPrereleaseFallbackEvent(message, error),
      suppressMissingManifestPrereleaseFallbackPromiseFailure: (message) =>
        this.suppressMissingManifestPrereleaseFallbackPromiseFailure(message),
      setAvailableReleaseUrl: (releaseUrl) => {
        this.availableReleaseUrl = releaseUrl
      },
      setAvailableVersion: (version) => {
        this.availableVersion = version
      },
      setUserInitiatedCheck: (value) => {
        this.userInitiatedCheck = value
      }
    })

    void this.checkForUpdateNudge()
    this.scheduleUpdateNudgeCheck()

    const checkDailyOnWake = () => {
      void this.checkForUpdateNudge()
      if (
        this.backgroundCheckLaunchPending ||
        this.currentStatus.state === 'checking' ||
        this.currentStatus.state === 'downloading'
      ) {
        return
      }
      const lastCheck = this._getLastUpdateCheckAt?.() ?? null
      const msSince = lastCheck === null ? Number.POSITIVE_INFINITY : Date.now() - lastCheck
      if (msSince >= AUTO_UPDATE_CHECK_INTERVAL_MS) {
        this.runBackgroundUpdateCheck()
        this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
      }
    }
    powerMonitor.on('resume', checkDailyOnWake)
    app.on('browser-window-focus', checkDailyOnWake)

    const lastUpdateCheckAt = opts?.getLastUpdateCheckAt?.() ?? null
    const msSinceLastCheck =
      lastUpdateCheckAt === null ? Number.POSITIVE_INFINITY : Date.now() - lastUpdateCheckAt
    if (
      msSinceLastCheck >= AUTO_UPDATE_CHECK_INTERVAL_MS ||
      previousPolicy?.forceUpdates ||
      requiredMinimumVersion(previousPolicy, app.getVersion())
    ) {
      this.runBackgroundUpdateCheck()
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    } else {
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS - msSinceLastCheck)
    }
  }
}
