import type {
  AutomationRun,
  AutomationRunChatAutoClose,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import * as runTracker from '../loading-store/automation-state/automation-runs-change-tracker'
import type { AutomationRunOperations } from './automation-run-operations'

export function updateAutomationRunChatAutoClose(
  operations: AutomationRunOperations,
  target: ReadonlyAutomationRun,
  sessionId: string,
  lifecycle: AutomationRunChatAutoClose | null
): AutomationRun | null {
  const runId = target.id
  const previous = (operations.state.automationRuns ?? []).find(
    (run) => run.id === runId && run.automationId === target.automationId
  )
  if (
    !previous ||
    previous.sessionKind !== 'chat' ||
    (previous.chatSessionId !== null && previous.chatSessionId !== sessionId) ||
    (lifecycle !== null &&
      operations.state.automationRuns.some(
        (run) => run.id !== runId && run.chatAutoClose?.sessionId === sessionId
      )) ||
    (previous.chatAutoClose && previous.chatAutoClose.sessionId !== sessionId) ||
    (lifecycle && lifecycle.sessionId !== sessionId)
  ) {
    return null
  }
  const current = previous.chatAutoClose
  if (
    current === lifecycle ||
    (current &&
      lifecycle &&
      current.sessionId === lifecycle.sessionId &&
      current.closesAt === lifecycle.closesAt &&
      current.kept === lifecycle.kept) ||
    (!current && lifecycle === null)
  ) {
    return previous
  }
  const { chatAutoClose: _dropped, ...withoutLifecycle } = previous
  const updated: AutomationRun = lifecycle
    ? { ...withoutLifecycle, chatAutoClose: lifecycle }
    : withoutLifecycle
  const previousRuns = operations.state.automationRuns
  const { nextRuns, delta } = runTracker.replaceAutomationRunById(previousRuns, runId, updated)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, previousRuns, nextRuns)
  operations.flush({ touchedAutomations: false })
  return updated
}
