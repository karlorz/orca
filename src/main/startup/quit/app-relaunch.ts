import path from 'node:path'
import { resolveEnsureManagedHomeAppImage } from '../../linux-home-update-policy'
import { getLinuxPackageTypeAsync } from '../../updater/linux-package/linux-update-package-type'
import { app } from 'electron'
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { runWithLaunchPath } from '../shell-environment/hydrate-shell-path'
import { getWindowsAdministratorRelaunchOptions } from '../../windows/windows-administrator-restart'
import { BACKGROUND_OPEN_ARG } from '../../../shared/app-lifecycle/launch/background-open-argv'
import { writeRuntimeRestartMarker } from '../../runtime/rpc/server/runtime-restart-marker-file'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

export type AppRelaunchReason =
  | 'admin-restart'
  | 'gpu-fallback'
  | 'profile-switch'
  | 'profile-transfer'
  | 'renderer-request'
  | 'windows-administrator'
  | 'wsl-drive-conversion'

async function getHomeAppImageRelaunchOptions(
  options?: Electron.RelaunchOptions
): Promise<Electron.RelaunchOptions | undefined> {
  if (process.platform !== 'linux' || !app.isPackaged || options?.execPath !== undefined) {
    return options
  }
  const homeDirectory = app.getPath('home')
  const image = await resolveEnsureManagedHomeAppImage({
    platform: process.platform,
    architecture: process.arch,
    packageType: await getLinuxPackageTypeAsync(),
    managed: process.env.ORCA_HOME_INSTALL_MANAGED,
    appImagePath: process.env.APPIMAGE,
    homeDirectory,
    execPath: process.execPath
  })
  if (
    !image ||
    image !== path.join(homeDirectory, '.local', 'opt', 'orca', 'orca-linux.AppImage')
  ) {
    return options
  }
  // Cached launches need the same extract-and-run settings as a home update restart.
  if (!process.env.APPIMAGE) {
    process.env.APPIMAGE_EXTRACT_AND_RUN = '1'
    process.env.ORCA_HOME_INSTALL_MANAGED = '1'
  }
  return { ...options, execPath: image, args: options?.args ?? process.argv.slice(1) }
}

export async function relaunchApp(
  reason: AppRelaunchReason,
  data?: CrashReportBreadcrumbData,
  options?: Electron.RelaunchOptions
): Promise<void> {
  // Persist the cause before relaunch can exit this process.
  recordDurableCrashBreadcrumb('app_relaunch_requested', { ...data, reason })
  const relaunchOptions = await getHomeAppImageRelaunchOptions(options ?? defaultRelaunchOptions())
  runWithLaunchPath(() => app.relaunch(relaunchOptions))
}

// The user restarted Orca, so the new window comes forward even when `orca open` started this one.
function defaultRelaunchOptions(): Electron.RelaunchOptions | undefined {
  const administrator = getWindowsAdministratorRelaunchOptions()
  if (!administrator && !process.argv.includes(BACKGROUND_OPEN_ARG)) {
    return undefined
  }
  const args = administrator?.args ?? process.argv.slice(1)
  return { ...administrator, args: args.filter((arg) => arg !== BACKGROUND_OPEN_ARG) }
}

/** Same-profile relaunches only: CLI callers in surviving terminals then wait instead of reopening Orca. */
export async function announceRuntimeRelaunch(): Promise<void> {
  await writeRuntimeRestartMarker(getCanonicalUserDataPath(), 'relaunch')
}

export async function runBeforeRelaunchCleanup(
  onBeforeRelaunch?: () => void | Promise<void>
): Promise<void> {
  try {
    await onBeforeRelaunch?.()
  } catch (error) {
    // Cleanup must not block relaunch; log only error.name to keep secrets out of logs.
    console.warn(
      '[app] Pre-relaunch cleanup failed; continuing relaunch:',
      error instanceof Error ? error.name : typeof error
    )
  }
}
