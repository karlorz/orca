import type { BrowserWindow } from 'electron'
import type { UpdaterSetupOptions } from './updater-setup-options'
import { UpdaterDownloadInstall } from './updater-download-install'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'

export abstract class UpdaterSetupConfiguration extends UpdaterDownloadInstall {
  applyAutomaticUpdatesSetting(): void {
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      return
    }
    if (this.autoUpdaterInitialized) {
      this.armAutomaticUpdateSchedules()
    }
    if (!this.isAutomaticDownloadAndInstallEnabled()) {
      return
    }
    if (this.currentStatus.state === 'downloaded' && !this.currentStatus.installing) {
      this.publishDownloadStatus(this.currentStatus)
    } else {
      this.downloadAvailableUpdateAutomatically()
    }
  }

  protected configureSetupOptions(
    mainWindow: BrowserWindow | null,
    opts: UpdaterSetupOptions | undefined,
    serveHandoffFailure: { reason: string; targetVersion: string } | null
  ): void {
    // Keep direct-window callers compatible; desktop composition supplies the lifecycle getter.
    this.getMainWindow = opts?.getMainWindow ?? (mainWindow ? () => mainWindow : this.getMainWindow)
    this.onBeforeQuitCleanup = opts?.onBeforeQuit ?? null
    this.onBeforeQuitFailure = opts?.onBeforeQuitFailure ?? 'continue'
    this.persistLastUpdateCheckAt = opts?.setLastUpdateCheckAt ?? null
    this._getLastUpdateCheckAt = opts?.getLastUpdateCheckAt ?? null
    this._getPendingUpdateNudgeId = opts?.getPendingUpdateNudgeId ?? null
    this._getDismissedUpdateNudgeId = opts?.getDismissedUpdateNudgeId ?? null
    this._setPendingUpdateNudgeId = opts?.setPendingUpdateNudgeId ?? null
    this._setDismissedUpdateNudgeId = opts?.setDismissedUpdateNudgeId ?? null
    this.getReleaseChannelOverride = opts?.getReleaseChannelOverride ?? null
    this.getTeamUpdatePolicy = opts?.getTeamUpdatePolicy ?? null
    this.teamRestartOptions = opts?.teamRestart
    this.getUpdateDelayDays = opts?.getUpdateDelayDays ?? null
    this.getAutomaticUpdateMode = opts?.getAutomaticUpdateMode ?? null
    this.getAutomaticUpdates = opts?.getAutomaticUpdates ?? null
    this.updateInstallMode = opts?.installMode ?? 'interactive'
    this.lastInstallDeferralVersion = { download: null, install: null }

    if (serveHandoffFailure) {
      recordUpdaterLifecycle(
        'headless_serve_handoff_failed',
        { reason: serveHandoffFailure.reason },
        { level: 'warn', message: 'Supervised serve update did not complete' }
      )
      this.sendStatus({
        state: 'error',
        ...updaterCodedMessage('serveUpdateIncomplete', { reason: serveHandoffFailure.reason }),
        failurePhase: 'install',
        version: serveHandoffFailure.targetVersion,
        userInitiated: true
      })
    }
  }
}
