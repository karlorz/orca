import { warnIfSiblingProfileRuntimeLive } from '../../runtime/sibling-profile-runtime-warning'
export { getServeOptions, type ServeOptions } from './serve-options'
import { app } from 'electron'
import { notifyServeSupervisorReady } from '../../updater/serve-update-handoff'
import { clearServeAbortPark } from '../../../shared/remote-runtime/serve-supervisor/serve-abort-park'
import { findBundledWebClientRoot } from '../../../shared/web-client/bundled-web-client-root'
import { buildServePairingReadiness, servePublishMode } from '../../server/serve-pairing-readiness'
import { mainProcessState as state } from '../main-process-state'
import type { ServeOptions } from './serve-options'

export function getBundledWebClientRoot(): string | undefined {
  return findBundledWebClientRoot(app.getAppPath())
}

export async function printServeReady(options: ServeOptions): Promise<void> {
  const runtime = state.core.runtime
  const runtimeRpc = state.core.runtimeRpc
  if (!runtime || !runtimeRpc) {
    throw new Error('Runtime server must be initialized before printing serve readiness')
  }
  // Validate project root before pairing publication can persist a pending device.
  const output = servePublishMode(options)
  await state.core.serveReadinessPublisher.publish(
    {
      runtimeId: runtime.getRuntimeId(),
      ...(await buildServePairingReadiness(options, runtimeRpc)),
      // WSL barrier fails open; pending warns clients PTY launch may still race repair.
      managedWslCliReconciliation: state.managedWslCliReconciliationStatus
    },
    output
  )
  notifyServeSupervisorReady(runtime.getRuntimeId())
  await warnIfSiblingProfileRuntimeLive({ thisUserDataPath: app.getPath('userData') })
  // Why: a serve that got this far proves this environment can launch it after all.
  clearServeAbortPark(app.getPath('userData'))
}
