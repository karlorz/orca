import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import type { AutomationRunTerminalHistory } from '../../../shared/automations/history/automation-run'
import { observeAutomationRunTerminal } from './automation-run-terminal-observation'
import type {
  AutomationRunTerminalIdentity,
  AutomationRunTerminalObservation,
  AutomationRunTerminalObservationHost
} from './automation-run-terminal-observation'

export type AutomationRunRecoveryOrigin = {
  executionHostId: string | null
  connectionId: string | null
  /** Proven account id; null means proven system default only when accountProven is true. */
  accountId: string | null
  /** True only when account identity comes from matching pane account proof. */
  accountProven: boolean
}

export type AutomationRunRecoveryAccountQuery = {
  ptyId: string
  paneKey: string
  incarnationId: string | null
  agent: string | null
  sessionId?: string
}

export type AutomationRunRecoveryAdmissionHost = {
  readExecutionHostId(worktreeId: string): string | null
  readRecoveryAccount(query: AutomationRunRecoveryAccountQuery): { accountId: string | null } | null
  canRecoverHistory(origin: AutomationRunRecoveryOrigin): boolean
  readStopProof(
    ptyId: string,
    incarnationId?: string
  ): 'exited' | 'live' | 'unverifiable' | 'missing'
}

export function incarnationBoundStopProof(
  verdict: { status: string; incarnationId?: string } | null,
  currentLiveIncarnationId: string | null,
  expectedIncarnationId: string | null | undefined
): 'exited' | 'live' | 'unverifiable' | 'missing' {
  if (!expectedIncarnationId) {
    return 'unverifiable'
  }
  if (currentLiveIncarnationId) {
    return 'live'
  }
  if (!verdict) {
    return 'missing'
  }
  if (verdict.status === 'live') {
    return 'live'
  }
  if (verdict.status !== 'exited') {
    return 'unverifiable'
  }
  return verdict.incarnationId === expectedIncarnationId ? 'exited' : 'unverifiable'
}

export type ReplayCloseLifecycle = {
  paneKey: string
  ptyId: string
  incarnationId: string | null
  closesAt: number | null
  kept: boolean
  activityGeneration: number
}

export function localAutomationRunRecoveryOriginAllowed(
  origin: AutomationRunRecoveryOrigin
): boolean {
  return (
    origin.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    (origin.connectionId === null || origin.connectionId === LOCAL_EXECUTION_HOST_ID) &&
    origin.accountProven
  )
}

export function readLiveRecoveryOrigin(
  host: Pick<AutomationRunRecoveryAdmissionHost, 'readExecutionHostId' | 'readRecoveryAccount'>,
  input: {
    workspaceId: string | null
    ptyId: string
    paneKey: string
    incarnationId: string | null
    agent: string | null
    connectionId?: string | null
    sessionId?: string
  }
): AutomationRunRecoveryOrigin {
  const proof = host.readRecoveryAccount({
    ptyId: input.ptyId,
    paneKey: input.paneKey,
    incarnationId: input.incarnationId,
    agent: input.agent,
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {})
  })
  return {
    executionHostId: input.workspaceId ? host.readExecutionHostId(input.workspaceId) : null,
    connectionId: input.connectionId ?? null,
    accountId: proof ? proof.accountId : null,
    accountProven: proof !== null
  }
}

export function persistedRecoveryOrigin(
  history: AutomationRunTerminalHistory
): AutomationRunRecoveryOrigin {
  return {
    executionHostId: history.executionHostId ?? null,
    connectionId: history.connectionId ?? null,
    accountId: history.accountId ?? null,
    accountProven: history.accountId !== undefined
  }
}

export function sameRecoveryOrigin(
  a: AutomationRunRecoveryOrigin,
  b: AutomationRunRecoveryOrigin
): boolean {
  return (
    a.executionHostId === b.executionHostId &&
    a.connectionId === b.connectionId &&
    a.accountId === b.accountId &&
    a.accountProven === b.accountProven
  )
}

export function recoveryStillAuthorized(
  host: Pick<AutomationRunRecoveryAdmissionHost, 'canRecoverHistory'>,
  origin: AutomationRunRecoveryOrigin
): boolean {
  return origin.accountProven && host.canRecoverHistory(origin)
}

export type LiveCloseRecoveryHost = AutomationRunTerminalObservationHost &
  Pick<AutomationRunRecoveryAdmissionHost, 'readRecoveryAccount' | 'canRecoverHistory'> & {
    readTypedInputRevision(ptyId: string): number
    readCurrentRun(
      runId: string,
      automationId: string
    ): {
      status: Parameters<typeof isFinalAutomationRunStatus>[0]
      terminalAutoClose?: { kept: boolean; closesAt: number | null; activityGeneration: number }
    } | null
  }

export function liveCloseRecoveryOrigin(
  host: Pick<AutomationRunRecoveryAdmissionHost, 'readExecutionHostId' | 'readRecoveryAccount'>,
  observed: AutomationRunTerminalObservation
): AutomationRunRecoveryOrigin {
  return readLiveRecoveryOrigin(host, {
    workspaceId: observed.workspaceId,
    ptyId: observed.ptyId,
    paneKey: observed.paneKey,
    incarnationId: observed.incarnationId,
    agent: observed.agent,
    ...(observed.connectionId !== undefined ? { connectionId: observed.connectionId } : {}),
    ...(observed.providerSession ? { sessionId: observed.providerSession.id } : {})
  })
}

export function liveCloseStillWanted(
  host: LiveCloseRecoveryHost,
  args: {
    runId: string
    automationId: string
    expected: AutomationRunTerminalIdentity
    generation: number
    inputRevision: number
    admittedOrigin: AutomationRunRecoveryOrigin
    wanted: () => boolean
  }
): boolean {
  const current = host.readCurrentRun(args.runId, args.automationId)
  const lifecycle = current?.terminalAutoClose
  const observed = observeAutomationRunTerminal(host, {
    ...args.expected,
    runId: args.runId
  })
  const freshOrigin = observed ? liveCloseRecoveryOrigin(host, observed) : null
  return (
    current !== null &&
    isFinalAutomationRunStatus(current.status) &&
    lifecycle != null &&
    lifecycle.kept !== true &&
    lifecycle.closesAt !== null &&
    lifecycle.activityGeneration === args.generation &&
    observed?.work.state === 'idle' &&
    host.readTypedInputRevision(args.expected.ptyId) === args.inputRevision &&
    freshOrigin !== null &&
    sameRecoveryOrigin(freshOrigin, args.admittedOrigin) &&
    recoveryStillAuthorized(host, freshOrigin) &&
    args.wanted()
  )
}

export type ReplayCloseRow = {
  status: Parameters<typeof isFinalAutomationRunStatus>[0]
  terminalAutoClose?: ReplayCloseLifecycle
  terminalHistory?: AutomationRunTerminalHistory
}

/** Reusable current-row replay check used before persist, after each persist await, and at layout admit. */
export function replayCloseRowAdmitted(
  host: Pick<AutomationRunRecoveryAdmissionHost, 'canRecoverHistory' | 'readStopProof'>,
  args: {
    current: ReplayCloseRow | null
    expected: {
      paneKey: string
      workspaceId: string | null
      ptyId: string
      incarnationId: string | null
    }
    replayed: AutomationRunTerminalHistory
    callerLifecycle?: Pick<ReplayCloseLifecycle, 'closesAt' | 'kept' | 'activityGeneration'>
    callerOperationId?: string
    wanted: () => boolean
  }
): boolean {
  const { current, expected, replayed } = args
  const lifecycle = current?.terminalAutoClose
  const rowHistory = current?.terminalHistory
  const identityMatches =
    expected.incarnationId != null &&
    expected.incarnationId !== '' &&
    expected.ptyId !== '' &&
    replayed.incarnationId === expected.incarnationId &&
    replayed.ptyId === expected.ptyId &&
    replayed.paneKey === expected.paneKey &&
    Boolean(replayed.operationId) &&
    rowHistory !== undefined &&
    rowHistory.operationId === replayed.operationId &&
    rowHistory.paneKey === replayed.paneKey &&
    rowHistory.ptyId === replayed.ptyId &&
    rowHistory.incarnationId === replayed.incarnationId &&
    rowHistory.worktreeId === replayed.worktreeId &&
    (rowHistory.state === 'archived' || rowHistory.state === 'stopped') &&
    (args.callerOperationId === undefined || args.callerOperationId === replayed.operationId)
  const lifecycleMatches =
    current != null &&
    isFinalAutomationRunStatus(current.status) &&
    lifecycle != null &&
    lifecycle.kept === false &&
    lifecycle.closesAt !== null &&
    Number.isInteger(lifecycle.activityGeneration) &&
    lifecycle.paneKey === replayed.paneKey &&
    lifecycle.ptyId === replayed.ptyId &&
    lifecycle.incarnationId === (replayed.incarnationId ?? null) &&
    (args.callerLifecycle === undefined ||
      (args.callerLifecycle.kept === false &&
        args.callerLifecycle.closesAt === lifecycle.closesAt &&
        args.callerLifecycle.activityGeneration === lifecycle.activityGeneration))
  const scopeMatches =
    replayed.executionHostId != null &&
    (expected.workspaceId == null || replayed.worktreeId === expected.workspaceId) &&
    recoveryStillAuthorized(host, persistedRecoveryOrigin(replayed))
  return (
    identityMatches &&
    lifecycleMatches &&
    scopeMatches &&
    host.readStopProof(expected.ptyId, expected.incarnationId ?? undefined) === 'exited' &&
    args.wanted()
  )
}

/** Post-stop layout writer admission for the live close path: archive/stopped row unchanged. */
export function normalRetireRowAdmitted(
  host: Pick<AutomationRunRecoveryAdmissionHost, 'canRecoverHistory'>,
  args: {
    current: ReplayCloseRow | null
    origin: AutomationRunRecoveryOrigin
    history: AutomationRunTerminalHistory
    wanted: () => boolean
  }
): boolean {
  const current = args.current
  const rowHistory = current?.terminalHistory
  const history = args.history
  return (
    current != null &&
    isFinalAutomationRunStatus(current.status) &&
    current.terminalAutoClose?.kept !== true &&
    rowHistory !== undefined &&
    rowHistory.state === 'stopped' &&
    rowHistory.operationId === history.operationId &&
    rowHistory.paneKey === history.paneKey &&
    rowHistory.ptyId === history.ptyId &&
    rowHistory.incarnationId === history.incarnationId &&
    rowHistory.worktreeId === history.worktreeId &&
    (rowHistory.accountId ?? null) === (history.accountId ?? null) &&
    recoveryStillAuthorized(host, args.origin) &&
    args.wanted()
  )
}
