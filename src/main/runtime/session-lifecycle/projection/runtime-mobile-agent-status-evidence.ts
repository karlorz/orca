import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { isClaudeLeadAwaitingWatchedShell } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { foldMainAgentWithRowChildWork } from '../../../../shared/agent-hook-listener/state/agent-hook-row-child-work-fold'

import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'

import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { publishedSessionFields } from './published-session-fields'

export type HookTurnFacts = Pick<
  AgentStatusEntry,
  'state' | 'agentType' | 'mainAgent' | 'restoredUnconfirmed' | 'subagents' | 'workingMode'
>

export function workingHookOwnsIdleTitleInterval(
  status: HookTurnFacts,
  observedAt: number,
  pty: RuntimePtyWorktreeRecord | null
): boolean {
  return (
    status.state === 'working' &&
    pty?.lastAgentStatus === 'idle' &&
    !terminalTitleBlocksExplicitAgentStatus(pty.lastOscTitle) &&
    ((isClaudeLeadAwaitingWatchedShell(status) &&
      observedAt > (pty.providerGenerationResetAtEpochMs ?? 0)) ||
      ((codexHookReportsRunningTurn(status, observedAt, pty) ||
        observedAt >
          Math.max(
            pty.lastAgentStatusRichInvalidatedAtEpochMs ?? 0,
            pty.lastAgentStatusStartedAtEpochMs ?? 0
          ) ||
        rowChildWorkHoldsIdleLead(status, observedAt, pty)) &&
        Date.now() - observedAt <= AGENT_STATUS_STALE_AFTER_MS))
  )
}

/** An idle lead does not end a turn the row's live children hold open, whichever report landed first (#39120). */
function rowChildWorkHoldsIdleLead(
  status: HookTurnFacts,
  observedAt: number,
  pty: RuntimePtyWorktreeRecord
): boolean {
  return (
    status.restoredUnconfirmed !== true &&
    observedAt > (pty.providerGenerationResetAtEpochMs ?? 0) &&
    foldMainAgentWithRowChildWork('done', { payload: status }).stateName !== 'done'
  )
}

export function codexHookReportsRunningTurn(
  status: HookTurnFacts,
  observedAt: number,
  pty: RuntimePtyWorktreeRecord | null
): boolean {
  const mainState = status.mainAgent?.state
  return (
    status.agentType === 'codex' &&
    status.restoredUnconfirmed !== true &&
    mainState !== undefined &&
    mainState !== 'done' &&
    observedAt > (pty?.providerGenerationResetAtEpochMs ?? 0)
  )
}

export function completedTurnFields(
  status: AgentStatusEntry
): Pick<
  AgentStatusEntry,
  'lastAssistantMessage' | 'lastAssistantMessageIsToolOutput' | 'interrupted'
> {
  if (status.state !== 'done') {
    return {}
  }
  return {
    ...(status.lastAssistantMessage
      ? {
          lastAssistantMessage: status.lastAssistantMessage,
          ...(status.lastAssistantMessageIsToolOutput != null
            ? { lastAssistantMessageIsToolOutput: status.lastAssistantMessageIsToolOutput }
            : {})
        }
      : {}),
    ...(status.interrupted != null ? { interrupted: status.interrupted } : {})
  }
}

export function ptyStatusEvidenceAt(
  pty: RuntimePtyWorktreeRecord,
  titleEvidenceAt: number
): number {
  return Math.max(titleEvidenceAt, pty.lastAgentStatusStartedAtEpochMs ?? 0)
}

type StatusBag = { agentStatus?: AgentStatusEntry }

export function projectMobileTabAgentStatus(input: {
  extraTabsStatus: AgentStatusEntry | null
  resolvedHostProjection: StatusBag | null
  build: () => StatusBag | Record<string, never>
  liveTitleEvidence: string | null
  pty: RuntimePtyWorktreeRecord | null
}): StatusBag | Record<string, never> {
  const status = input.extraTabsStatus
  const liveSignal = status?.interactivePrompt != null || status?.toolName != null
  const keepFull = Boolean(
    status &&
    ((status.state !== 'done' &&
      input.pty?.lastOscTitleEpochMs != null &&
      input.liveTitleEvidence === (input.pty.lastOscTitle?.trim() || null)) ||
      !terminalTitleBlocksExplicitAgentStatus(input.liveTitleEvidence) ||
      liveSignal)
  )
  const extra: StatusBag | null = !status
    ? null
    : keepFull
      ? { agentStatus: status }
      : status.agentType != null
        ? { agentStatus: demoteRuntimeMobileAgentStatus(status, input.pty) }
        : null
  const built = extra ?? input.resolvedHostProjection ?? input.build()
  if (
    extra == null &&
    built.agentStatus &&
    terminalTitleBlocksExplicitAgentStatus(input.liveTitleEvidence) &&
    !liveSignal
  ) {
    return { agentStatus: demoteRuntimeMobileAgentStatus(built.agentStatus, input.pty) }
  }
  return built
}

export function demoteRuntimeMobileAgentStatus(
  status: AgentStatusEntry,
  pty: RuntimePtyWorktreeRecord | null
): AgentStatusEntry {
  if (status.state === 'done') {
    const completedStatus = { ...status }
    delete completedStatus.terminalTitle
    return completedStatus
  }
  return {
    state: 'done',
    prompt: '',
    // A demotion supersedes the status it replaces, so it must never sort behind it.
    updatedAt:
      pty?.lastOscTitleEpochMs != null
        ? Math.max(status.updatedAt, ptyStatusEvidenceAt(pty, pty.lastOscTitleEpochMs))
        : status.updatedAt,
    stateStartedAt: pty?.lastAgentStatusStartedAtEpochMs ?? status.stateStartedAt,
    paneKey: status.paneKey,
    stateHistory: [],
    agentType: status.agentType,
    ...(status.terminalHandle ? { terminalHandle: status.terminalHandle } : {}),
    ...(status.orchestration ? { orchestration: status.orchestration } : {}),
    ...completedTurnFields(status),
    ...publishedSessionFields(status)
  }
}
