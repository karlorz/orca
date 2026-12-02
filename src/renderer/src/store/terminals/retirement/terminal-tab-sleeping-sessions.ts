import { isWorkspaceSleepRecord } from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'

export function markClosedTabSessionsForExplicitResume(
  records: Record<string, SleepingAgentSessionRecord>,
  tabId: string
): Record<string, SleepingAgentSessionRecord> {
  let next = records
  for (const [paneKey, record] of Object.entries(records)) {
    if (!paneKey.startsWith(`${tabId}:`) && record.tabId !== tabId) {
      continue
    }
    if (!record.providerSession || record.interrupted === true) {
      continue
    }
    // Why: a kept workspace-sleep record would read as stranded once its tab is gone, and the
    // activation sweep reopens stranded sleeps (#33598). An explicit close keeps only the
    // explicit Resume workspace handle, so it leaves as a live record.
    if (record.state === 'done' && !isWorkspaceSleepRecord(record)) {
      continue
    }
    if (next === records) {
      next = { ...records }
    }
    next[paneKey] = {
      ...record,
      state: 'done',
      origin: 'live',
      restoreOnTabOpenOnly: true,
      updatedAt: Date.now()
    }
  }
  return next
}

export function removeSleepingAgentSessionsForTab(
  records: Record<string, SleepingAgentSessionRecord>,
  tabId: string
): Record<string, SleepingAgentSessionRecord> {
  let next = records
  for (const [paneKey, record] of Object.entries(records)) {
    if (!paneKey.startsWith(`${tabId}:`) && record.tabId !== tabId) {
      continue
    }
    // Why: Resume workspace still needs `--resume` after the Claude tab closes.
    if (record.state === 'done' && record.interrupted !== true) {
      continue
    }
    if (next === records) {
      next = { ...records }
    }
    delete next[paneKey]
  }
  return next
}

/** Marks a closed tab's resumable sessions for explicit Resume, then drops the rest. */
export function retireSleepingSessionsForClosedTab(
  records: Record<string, SleepingAgentSessionRecord>,
  tabId: string
): Record<string, SleepingAgentSessionRecord> {
  return removeSleepingAgentSessionsForTab(
    markClosedTabSessionsForExplicitResume(records, tabId),
    tabId
  )
}
