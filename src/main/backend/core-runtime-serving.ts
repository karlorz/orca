import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import type { BackendServiceCleanup } from './service-composition'
import type { OrcadUsageClients } from '../orcad/host-runtime/orcad-usage-service'
import {
  orcadSchedulersKeepHostBusy,
  startOrcadSchedulers
} from '../orcad/host-runtime/orcad-schedulers'
import { startOrcadDesktopPushService } from '../orcad/host-runtime/orcad-desktop-push'
import { startOrcadManagedRuntimeReleases } from '../orcad/host-runtime/orcad-runtime-attachments'
import { describeOrcadBindExposure } from '../../shared/remote-runtime/orcad-lifecycle/orcad-bind-address'
import { buildOrcadServeReadiness } from '../orcad/serve-startup/orcad-serve-readiness'
import { ServeReadinessPublisher } from '../server/serve-readiness'
import { servePublishMode } from '../server/serve-pairing-readiness'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import type { OrcadHandle, OrcadOptions } from '../orcad/serve-startup/orcad-start-contract'
import type { OrcadHealth } from '../orcad/diagnostics/orcad-health'
import type { beginOrcadIdleExit } from '../orcad/host-lifecycle/idle-exit/orcad-managed-idle-exit-host'

export type OrcadRuntimeServingHost = {
  runtime: OrcaRuntimeService
  profileStore: Store & { hasStagedOrcadMigrationCatalog: () => boolean }
  usageClients: OrcadUsageClients
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  connector: { connect: () => void }
  relay: { start: (rpc: OrcaRuntimeRpcServer) => void }
  rpc: OrcaRuntimeRpcServer
  bindHost: string
  options: OrcadOptions
  collectHealth: () => Promise<OrcadHealth>
  chatJournal: { serving: (runtime: OrcaRuntimeService) => void }
  reportStartupTiming: () => void
  managedAgentHooks: { readinessPublished: () => void }
  idleExitStartup: ReturnType<typeof beginOrcadIdleExit>
  agentHookServer: { getStatusSnapshot: () => { state: string }[] }
}

export async function finishOrcadRuntimeServing(
  host: OrcadRuntimeServingHost
): Promise<Pick<OrcadHandle, 'readiness'>> {
  startOrcadSchedulers(host.runtime, host.profileStore, host.usageClients, host.registerCleanup)
  host.connector.connect()
  host.relay.start(host.rpc)
  startOrcadDesktopPushService(host.runtime, host.rpc)
  console.error(`[orcad] ${describeOrcadBindExposure(host.bindHost)}`)

  const readiness = await buildOrcadServeReadiness({
    options: host.options,
    runtimeId: host.runtime.getRuntimeId(),
    rpc: host.rpc,
    collectHealth: host.collectHealth
  })

  await new ServeReadinessPublisher().publish(readiness, servePublishMode(host.options))
  host.chatJournal.serving(host.runtime)
  await startOrcadManagedRuntimeReleases(host.runtime)
  host.reportStartupTiming()
  host.managedAgentHooks.readinessPublished()

  await host.idleExitStartup.start({
    rpc: host.rpc,
    agentStates: () => host.agentHookServer.getStatusSnapshot(),
    hasStagedMigration: () => host.profileStore.hasStagedOrcadMigrationCatalog(),
    automationsBusy: () => orcadSchedulersKeepHostBusy(host.runtime, host.profileStore),
    emulatorsBusy: async () =>
      (await host.runtime.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false,
    registerCleanup: host.registerCleanup
  })
  return { readiness }
}
