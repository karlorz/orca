import { createAutomationAgentResultSource } from '../automations/automation-run-agent-result-source'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { DesktopCoreNative } from './desktop-core-composition-types'
import { desktopAutomationService } from './bot-subsystems-demand'

export function composeDesktopAutomationService(
  runtime: OrcaRuntimeService,
  store: Store,
  claudeUsage: AutomationUsageClient,
  codexUsage: AutomationUsageClient,
  native: Pick<DesktopCoreNative, 'isServeMode' | 'isQuitting' | 'isNativeUpdateInstallUnderWay'>
) {
  return desktopAutomationService(runtime, {
    agentResultSource: createAutomationAgentResultSource(agentHookServer),
    store,
    runtime,
    claudeUsage,
    codexUsage,
    // Remote clients mirror schedules; only server processes execute remote_host_service ownership.
    allowRemoteHostScheduling: native.isServeMode(),
    enableTerminalAutoClose: !native.isServeMode(),
    // A macOS update closes windows long before will-quit.
    isHostQuitting: () => native.isQuitting() || native.isNativeUpdateInstallUnderWay()
  })
}
