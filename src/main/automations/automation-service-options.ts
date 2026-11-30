import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import type { PublishAutomationsChanged } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import type { AutomationService } from './automation-service'
import type { createAutomationRunResultCapture } from './automation-run-result-capture'
import type * as Launch from './launch/automation-launch'
import type { AutomationRunTerminalObserver } from './observation/run-completion-watcher'
import type { RunTerminalRetention } from './terminal-retention/run-terminal-retention'

export type AutomationServiceOptions = {
  tickMs?: number
  claudeUsage?: AutomationUsageClient
  codexUsage?: AutomationUsageClient
  allowRemoteHostScheduling?: boolean
  terminalLauncher?: Launch.AutomationTerminalLauncher
  botDispatcher?: Launch.AutomationBotLauncher
  onRunRefused?: (automation: Automation, error: string) => void
  chatDispatcher?: Launch.AutomationLauncher
  agentResultSource?: Parameters<typeof createAutomationRunResultCapture>[0]
  terminalObserver?: AutomationRunTerminalObserver
  isHostQuitting?: () => boolean
  onAutomationsChanged?: PublishAutomationsChanged
  runTerminalRetention?: (service: AutomationService) => RunTerminalRetention
}
