import type { Store } from '../persistence/loading-store/store'
import type {
  AutomationRunChatAutoClose,
  ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import type { WorkerAutoCloseState } from '../../shared/orchestration/workers/worker-auto-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationChatAutoCloseHost } from './automation-chat-auto-close-host'

export type AutomationChatLifecycleDeps = {
  store: Pick<Store, 'listAutomationRuns' | 'updateAutomationRunChatAutoClose'>
  runtime: OrcaRuntimeService
  host: AutomationChatAutoCloseHost
  timers: Map<string, ReturnType<typeof setTimeout>>
  closing: Set<string>
  persistFailed: Set<string>
  runsBySession: Map<string, { runId: string; automationId: string }>
  persist: (key: string) => Promise<boolean>
  write: (
    runId: string,
    sessionId: string,
    lifecycle: AutomationRunChatAutoClose | null
  ) => ReadonlyAutomationRun | null
  read: (sessionId: string) => WorkerAutoCloseState | null
  observeWork: (sessionId: string) => void
}
