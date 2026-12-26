import type {
  AutomationRun,
  AutomationRunChatAutoClose,
  AutomationRunTerminalAutoClose,
  AutomationRunTerminalHistory,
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
      current.workspaceId === lifecycle.workspaceId &&
      current.closesAt === lifecycle.closesAt &&
      current.kept === lifecycle.kept &&
      current.graceStartedAt === lifecycle.graceStartedAt &&
      current.activityGeneration === lifecycle.activityGeneration) ||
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

function sameTerminalHistory(
  a: AutomationRunTerminalHistory | undefined,
  b: AutomationRunTerminalHistory | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.worktreeId === b.worktreeId &&
    a.paneKey === b.paneKey &&
    a.agent === b.agent &&
    a.providerSession.key === b.providerSession.key &&
    a.providerSession.id === b.providerSession.id &&
    a.providerSession.transcriptPath === b.providerSession.transcriptPath &&
    a.providerSession.cwd === b.providerSession.cwd &&
    a.providerSession.effort === b.providerSession.effort &&
    a.providerSession.permissionMode === b.providerSession.permissionMode &&
    a.connectionId === b.connectionId &&
    a.executionHostId === b.executionHostId &&
    a.accountId === b.accountId &&
    JSON.stringify(a.launchConfig ?? null) === JSON.stringify(b.launchConfig ?? null) &&
    a.outputCapturedAt === b.outputCapturedAt &&
    a.operationId === b.operationId &&
    a.state === b.state
  )
}

export function updateAutomationRunTerminalAutoClose(
  operations: AutomationRunOperations,
  target: ReadonlyAutomationRun,
  lifecycle: AutomationRunTerminalAutoClose | null
): AutomationRun | null {
  const runId = target.id
  const previous = (operations.state.automationRuns ?? []).find(
    (run) => run.id === runId && run.automationId === target.automationId
  )
  if (!previous || previous.sessionKind !== 'terminal') {
    return null
  }
  if (lifecycle && previous.terminalPaneKey && previous.terminalPaneKey !== lifecycle.paneKey) {
    return null
  }
  const current = previous.terminalAutoClose
  if (
    current === lifecycle ||
    (current &&
      lifecycle &&
      current.paneKey === lifecycle.paneKey &&
      current.ptyId === lifecycle.ptyId &&
      current.incarnationId === lifecycle.incarnationId &&
      current.workspaceId === lifecycle.workspaceId &&
      current.closesAt === lifecycle.closesAt &&
      current.kept === lifecycle.kept &&
      current.activityGeneration === lifecycle.activityGeneration &&
      current.firstEnableGraceVersion === lifecycle.firstEnableGraceVersion) ||
    (!current && lifecycle === null)
  ) {
    return previous
  }
  const { terminalAutoClose: _dropped, ...withoutLifecycle } = previous
  const updated: AutomationRun = lifecycle
    ? { ...withoutLifecycle, terminalAutoClose: lifecycle }
    : withoutLifecycle
  const previousRuns = operations.state.automationRuns
  const { nextRuns, delta } = runTracker.replaceAutomationRunById(previousRuns, runId, updated)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, previousRuns, nextRuns)
  operations.flush({ touchedAutomations: false })
  return updated
}

/** Writes detached history onto the run; missing ownership leaves the pane open. Nulling terminalAutoClose does not drop it. */
export function persistAutomationRunTerminalHistory(
  operations: AutomationRunOperations,
  target: ReadonlyAutomationRun,
  history: AutomationRunTerminalHistory
): AutomationRun | null {
  const previous = (operations.state.automationRuns ?? []).find(
    (run) => run.id === target.id && run.automationId === target.automationId
  )
  if (!previous || previous.sessionKind !== 'terminal') {
    return null
  }
  if (sameTerminalHistory(previous.terminalHistory, history)) {
    return previous
  }
  const updated: AutomationRun = { ...previous, terminalHistory: history }
  const previousRuns = operations.state.automationRuns
  const { nextRuns, delta } = runTracker.replaceAutomationRunById(
    previousRuns,
    previous.id,
    updated
  )
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, previousRuns, nextRuns)
  operations.flush({ touchedAutomations: false })
  return updated
}
