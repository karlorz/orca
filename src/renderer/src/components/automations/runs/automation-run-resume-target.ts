import type { AppState } from '@/store/types'
import { findQueuedAgentResumeTab } from '@/lib/queued-agent-resume-tab'
import { stablePaneHasLivePty } from '@/lib/agent-session/resume/sleeping-agent-pane-ownership'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { terminalLayoutContainsLeaf } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'

export function findAutomationRunSleepingRecord(
  run: AutomationRun,
  state: Pick<AppState, 'sleepingAgentSessionsByPaneKey' | 'pendingStartupByTabId'>
): SleepingAgentSessionRecord | undefined {
  const matchesRun = (record: SleepingAgentSessionRecord | undefined) => {
    const sessionId = run.providerSessionId ?? run.usage?.providerSessionId
    return (
      record?.worktreeId === run.workspaceId &&
      record?.paneKey === run.terminalPaneKey &&
      (!sessionId || record.providerSession.id === sessionId)
    )
  }
  const saved = run.terminalPaneKey
    ? state.sleepingAgentSessionsByPaneKey[run.terminalPaneKey]
    : undefined
  if (matchesRun(saved)) {
    return saved
  }
  for (const startup of Object.values(state.pendingStartupByTabId)) {
    const source = startup.resumeSource
    if (source && !source.cancelled && matchesRun(source.record)) {
      return source.record
    }
  }
  return undefined
}

export function findAutomationRunResumeTarget(
  record: SleepingAgentSessionRecord,
  state: Pick<
    AppState,
    | 'tabsByWorktree'
    | 'pendingStartupByTabId'
    | 'automaticAgentResumeClaimsByTabId'
    | 'agentStatusByPaneKey'
    | 'ptyIdsByTabId'
    | 'terminalLayoutsByTabId'
    | 'sleepingAgentSessionsByPaneKey'
  >
): { tabId: string; leafId?: string } | null {
  const tabIds = new Set((state.tabsByWorktree[record.worktreeId] ?? []).map((tab) => tab.id))
  for (const entry of state.agentStatusByPaneKey.values()) {
    const pane = parsePaneKey(entry.paneKey)
    if (
      pane &&
      tabIds.has(pane.tabId) &&
      (!entry.tabId || entry.tabId === pane.tabId) &&
      (!entry.worktreeId || entry.worktreeId === record.worktreeId) &&
      entry.agentType === record.agent &&
      agentProviderSessionsEqual(record.agent, entry.providerSession, record.providerSession) &&
      stablePaneHasLivePty(
        pane.tabId,
        pane.leafId,
        state.ptyIdsByTabId,
        state.terminalLayoutsByTabId[pane.tabId]
      )
    ) {
      return { tabId: pane.tabId, leafId: pane.leafId }
    }
  }
  for (const sleeping of Object.values(state.sleepingAgentSessionsByPaneKey)) {
    const pane = parsePaneKey(sleeping.paneKey)
    const root = pane ? state.terminalLayoutsByTabId[pane.tabId]?.root : null
    if (
      pane &&
      root &&
      tabIds.has(pane.tabId) &&
      sleeping.worktreeId === record.worktreeId &&
      sleeping.agent === record.agent &&
      agentProviderSessionsEqual(record.agent, sleeping.providerSession, record.providerSession) &&
      terminalLayoutContainsLeaf(root, pane.leafId)
    ) {
      return { tabId: pane.tabId, leafId: pane.leafId }
    }
  }
  const queuedTabId = findQueuedAgentResumeTab(record, state)
  return queuedTabId ? { tabId: queuedTabId } : null
}
