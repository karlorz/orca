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
  readStopProof(ptyId: string): 'exited' | 'live' | 'unverifiable' | 'missing'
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

export function archivedReplayCloseAdmitted(
  host: Pick<AutomationRunRecoveryAdmissionHost, 'canRecoverHistory' | 'readStopProof'>,
  args: {
    expected: {
      paneKey: string
      workspaceId: string | null
      ptyId: string
      incarnationId: string | null
    }
    lifecycle: ReplayCloseLifecycle | null | undefined
    callerLifecycle?: Pick<ReplayCloseLifecycle, 'closesAt' | 'kept' | 'activityGeneration'>
    callerOperationId?: string
    replayed: AutomationRunTerminalHistory
    wanted: () => boolean
  }
): boolean {
  const { expected, lifecycle, replayed } = args
  const identityMatches =
    replayed.paneKey === expected.paneKey &&
    replayed.ptyId === expected.ptyId &&
    replayed.incarnationId === expected.incarnationId &&
    Boolean(expected.ptyId) &&
    Boolean(expected.incarnationId) &&
    Boolean(replayed.operationId) &&
    (args.callerOperationId === undefined || args.callerOperationId === replayed.operationId)
  const lifecycleMatches =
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
    host.readStopProof(expected.ptyId) === 'exited' &&
    args.wanted()
  )
}
