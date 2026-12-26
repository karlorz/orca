import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../shared/agent-status/lifecycle/agent-background-wait'
import type { AutomationRunTerminalHistory } from '../../../shared/automations/history/automation-run'

export type AutomationRunTerminalIdentity = {
  paneKey: string
  workspaceId: string | null
  ptyId: string
  incarnationId: string | null
  runId?: string
}

export type AutomationRunTerminalWork = {
  state: 'idle' | 'busy' | 'unknown'
  actionablePrompt: boolean
  starting: boolean
}

export type AutomationRunTerminalObservation = AutomationRunTerminalIdentity & {
  handle: string
  work: AutomationRunTerminalWork
  agent: string | null
  providerSession: AgentProviderSessionMetadata | null
  launchConfig?: AgentStatusIpcPayload['launchConfig']
  connectionId?: string | null
}

export type AutomationRunTerminalStatusRow = AgentStatusIpcPayload

export type AutomationRunTerminalObservationHost = {
  getTerminalHandleForPaneKey(paneKey: string): string | null
  getTerminalPtyIdForHandle(handle: string): string | null
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
  getLivePtyForHandle(handle: string): {
    pty: { ptyId: string; worktreeId: string; incarnationId?: string | null }
  } | null
  hasHeldInput(ptyId: string): boolean
  subprocessState(ptyId: string): 'none' | 'live' | 'unknown'
  readExecutionHostId(worktreeId: string): string | null
}

function liveIpcSubagent(row: AgentStatusIpcPayload): boolean {
  return (row.subagents ?? []).some(
    (child) => child.state === 'working' || child.state === 'blocked' || child.state === 'waiting'
  )
}

function unverifiableIpcSubagent(row: AgentStatusIpcPayload): boolean {
  return (row.subagents ?? []).some((child) => child.state === 'unverifiable')
}

/** IPC payload subprocess facts: named background commands, background-wait, and live subagent snapshots. */
export function automationRunTerminalIpcSubprocessState(
  rows: readonly AgentStatusIpcPayload[]
): 'none' | 'live' | 'unknown' {
  if (rows.length === 0) {
    return 'unknown'
  }
  if (
    rows.some(
      (row) =>
        (row.backgroundCommands?.length ?? 0) > 0 ||
        agentBackgroundWait(row) != null ||
        liveIpcSubagent(row)
    )
  ) {
    return 'live'
  }
  if (rows.some(unverifiableIpcSubagent)) {
    return 'unknown'
  }
  const published = rows.some(
    (row) => row.backgroundCommands !== undefined || row.subagents !== undefined
  )
  return published ? 'none' : 'unknown'
}

function ownedLiveRows(
  rows: readonly AgentStatusIpcPayload[],
  expected: AutomationRunTerminalIdentity
): AgentStatusIpcPayload[] {
  return rows.filter((row) => {
    if (row.providerSessionOnly) {
      return false
    }
    if (row.paneKey !== expected.paneKey) {
      return false
    }
    if (row.paneSleep?.ptyId && row.paneSleep.ptyId !== expected.ptyId) {
      return false
    }
    if (expected.runId && row.runId !== expected.runId) {
      return false
    }
    return true
  })
}

function ownedWork(
  rows: readonly AgentStatusIpcPayload[],
  expected: AutomationRunTerminalIdentity,
  host: Pick<AutomationRunTerminalObservationHost, 'hasHeldInput' | 'subprocessState'>
): AutomationRunTerminalWork {
  const live = ownedLiveRows(rows, expected)
  if (live.length === 0) {
    return { state: 'unknown', actionablePrompt: false, starting: false }
  }
  const starting = live.some((row) => row.state === 'working' && row.stateStartedAt == null)
  const actionablePrompt = live.some((row) => row.state === 'blocked' || row.state === 'waiting')
  const busy = live.some(
    (row) => row.state === 'working' || row.state === 'blocked' || row.state === 'waiting'
  )
  const subprocess = host.subprocessState(expected.ptyId)
  const held = host.hasHeldInput(expected.ptyId)
  const ipcSubprocess = automationRunTerminalIpcSubprocessState(live)
  if (
    busy ||
    starting ||
    actionablePrompt ||
    held ||
    subprocess === 'live' ||
    ipcSubprocess === 'live'
  ) {
    return { state: 'busy', actionablePrompt, starting }
  }
  if (subprocess === 'unknown' || ipcSubprocess === 'unknown') {
    return { state: 'unknown', actionablePrompt: false, starting: false }
  }
  if (live.length > 0 && live.every((row) => row.state === 'done')) {
    return { state: 'idle', actionablePrompt: false, starting: false }
  }
  return { state: 'unknown', actionablePrompt: false, starting: false }
}

export function automationRunTerminalHistoryTarget(run: {
  terminalHistory?: AutomationRunTerminalHistory
}): AutomationRunTerminalHistory | null {
  return run.terminalHistory ?? null
}

export function observeAutomationRunTerminal(
  host: AutomationRunTerminalObservationHost,
  expected: AutomationRunTerminalIdentity
): AutomationRunTerminalObservation | null {
  if (!expected.incarnationId) {
    return null
  }
  const handle = host.getTerminalHandleForPaneKey(expected.paneKey)
  if (!handle) {
    return null
  }
  const live = host.getLivePtyForHandle(handle)
  if (!live || live.pty.ptyId !== expected.ptyId) {
    return null
  }
  if (expected.workspaceId && live.pty.worktreeId !== expected.workspaceId) {
    return null
  }
  const ptyId = host.getTerminalPtyIdForHandle(handle)
  if (ptyId !== expected.ptyId) {
    return null
  }
  if ((live.pty.incarnationId ?? null) !== expected.incarnationId) {
    return null
  }
  const rows = host.getAgentStatusRowsForPane(expected.paneKey)
  const liveRow = ownedLiveRows(rows, expected).find((row) => row.providerSession)
  return {
    ...expected,
    handle,
    work: ownedWork(rows, expected, host),
    agent: liveRow?.agentType ?? null,
    providerSession: liveRow?.providerSession ?? null,
    ...(liveRow?.launchConfig ? { launchConfig: liveRow.launchConfig } : {}),
    ...(liveRow?.connectionId !== undefined ? { connectionId: liveRow.connectionId } : {})
  }
}
