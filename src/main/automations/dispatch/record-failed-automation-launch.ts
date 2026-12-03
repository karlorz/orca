import type { Store } from '../../persistence/loading-store/store'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import { AutomationDispatchCancelledError } from './automation-dispatch-cancelled-error'

/** Only an unlaunched run of the active generation fails; a flush error after launch is not a launch failure. */
export async function recordFailedAutomationLaunch(input: {
  store: Store
  run: AutomationRun
  error: unknown
  active: boolean
  markDispatchResult: (result: AutomationDispatchResult) => Promise<unknown>
}): Promise<void> {
  const { store, run, error } = input
  const current = store.listAutomationRuns(run.automationId).find((r) => r.id === run.id)
  const unlaunched = current?.status === 'pending' || current?.status === 'dispatching'
  if (unlaunched && input.active && !(error instanceof AutomationDispatchCancelledError)) {
    const message = error instanceof Error ? error.message : String(error)
    await input.markDispatchResult({ runId: run.id, status: 'dispatch_failed', error: message })
  }
}
