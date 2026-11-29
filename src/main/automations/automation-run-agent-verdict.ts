import type { AutomationRun } from '../../shared/automations-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { selectFreshExplicitAgentStatusRow } from '../runtime/workspaces/process-listing/runtime-hook-agent-row-selection'
import { automationAgentCompletionResult } from '../../shared/automation-agent-completion-result'

export function readAutomationRunAgentCompletion(
  run: AutomationRun,
  handle: string,
  rows: readonly AgentStatusIpcPayload[]
): ReturnType<typeof automationAgentCompletionResult> | undefined {
  const row = selectFreshExplicitAgentStatusRow({
    handles: [handle],
    paneKeys: run.terminalPaneKey ? [run.terminalPaneKey] : [],
    hookRows: rows
  })
  const startedAt = run.startedAt ?? run.dispatchedAt ?? run.createdAt
  const completion = row ? automationAgentCompletionResult(row) : undefined
  if (
    !row ||
    (row.sessionBoundary === true && completion?.status !== 'dispatch_failed') ||
    (row.evidenceObservedAt ?? row.receivedAt) < startedAt ||
    (row.mainAgent?.stateStartedAt ?? row.stateStartedAt) < startedAt ||
    (row.mainAgent?.state ?? row.state) !== 'done' ||
    (row.worktreeId && row.worktreeId !== run.workspaceId) ||
    (row.terminalHandle && row.terminalHandle !== handle) ||
    (run.providerSessionId &&
      row.providerSession?.id &&
      row.providerSession.id !== run.providerSessionId)
  ) {
    return undefined
  }
  return completion
}
