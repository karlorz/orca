import { randomUUID } from 'node:crypto'
import {
  isFinalAutomationRunStatus,
  type AutomationRun,
  type AutomationRunTerminalHistory
} from '../../../shared/automations/history/automation-run'
import {
  observeAutomationRunTerminal,
  type AutomationRunTerminalIdentity,
  type AutomationRunTerminalObservationHost
} from './automation-run-terminal-observation'
import {
  acquireAutomationRunTerminalClosing,
  releaseAutomationRunTerminalClosing,
  type AutomationRunTerminalClosingClaim,
  type AutomationRunTerminalClosingToken
} from './automation-run-terminal-closing'
import { persistableAutomationRunLaunchConfig } from './persistable-automation-run-launch-env'

export type CloseAutomationRunTerminalInput = {
  expected: AutomationRunTerminalIdentity
  run: Pick<
    AutomationRun,
    | 'id'
    | 'automationId'
    | 'status'
    | 'terminalAutoClose'
    | 'terminalHistory'
    | 'workspaceId'
    | 'outputSnapshot'
  >
  wanted: () => boolean
  persistHistory: (history: AutomationRunTerminalHistory) => Promise<boolean>
}

export type CloseAutomationRunTerminalResult =
  | { closed: true; history: AutomationRunTerminalHistory; stopped: true; retired: boolean }
  | { closed: false; reason: string }

export type CloseAutomationRunTerminalHost = AutomationRunTerminalObservationHost & {
  stopAndWait(
    ptyId: string,
    opts: {
      keepHistory: true
      expectedIncarnationId: string
      admit: () => boolean
    }
  ): Promise<boolean>
  retireExitedSurface(expected: AutomationRunTerminalIdentity): Promise<boolean>
  readTypedInputRevision(ptyId: string): number
  readCurrentRun(runId: string, automationId: string): CloseAutomationRunTerminalInput['run'] | null
  readStopProof(ptyId: string): 'exited' | 'live' | 'unverifiable' | 'missing'
}

function stillWanted(
  host: CloseAutomationRunTerminalHost,
  input: CloseAutomationRunTerminalInput,
  generation: number,
  inputRevision: number
): boolean {
  const current = host.readCurrentRun(input.run.id, input.run.automationId)
  const lifecycle = current?.terminalAutoClose
  const observed = observeAutomationRunTerminal(host, {
    ...input.expected,
    runId: input.run.id
  })
  return (
    current !== null &&
    isFinalAutomationRunStatus(current.status) &&
    lifecycle != null &&
    lifecycle.kept !== true &&
    lifecycle.closesAt !== null &&
    lifecycle.activityGeneration === generation &&
    observed?.work.state === 'idle' &&
    host.readTypedInputRevision(input.expected.ptyId) === inputRevision &&
    input.wanted()
  )
}

export async function closeAutomationRunTerminal(
  host: CloseAutomationRunTerminalHost,
  input: CloseAutomationRunTerminalInput
): Promise<CloseAutomationRunTerminalResult> {
  const expected = { ...input.expected, runId: input.run.id }
  const current = host.readCurrentRun(input.run.id, input.run.automationId)
  if (!current) {
    return { closed: false, reason: 'identity-mismatch' }
  }
  if (current.terminalHistory?.state === 'retired') {
    return { closed: false, reason: 'already-retired' }
  }
  const observed = observeAutomationRunTerminal(host, expected)
  if (
    !observed &&
    (current.terminalHistory?.state === 'archived' || current.terminalHistory?.state === 'stopped')
  ) {
    const replayed = current.terminalHistory
    const identityMatches =
      replayed.paneKey === input.expected.paneKey &&
      replayed.ptyId === input.expected.ptyId &&
      replayed.incarnationId === input.expected.incarnationId &&
      Boolean(input.expected.incarnationId)
    const scopeMatches = replayed.executionHostId === 'local' && current.terminalAutoClose?.kept !== true
    const exited = host.readStopProof(input.expected.ptyId) === 'exited'
    if (!identityMatches || !scopeMatches || !exited || !input.wanted()) {
      return { closed: false, reason: 'replay-unproven' }
    }
    if (replayed.state === 'archived') {
      if (!(await input.persistHistory({ ...replayed, state: 'stopped' }))) {
        return { closed: false, reason: 'persist-failed' }
      }
    }
    let retired = false
    try {
      retired = await host.retireExitedSurface(input.expected)
    } catch {
      retired = false
    }
    const finalHistory: AutomationRunTerminalHistory = {
      ...replayed,
      state: retired ? 'retired' : 'stopped'
    }
    if (retired && !(await input.persistHistory(finalHistory))) {
      return {
        closed: true,
        history: { ...replayed, state: 'stopped' },
        stopped: true,
        retired: false
      }
    }
    return { closed: true, history: finalHistory, stopped: true, retired }
  }
  if (!observed) {
    return { closed: false, reason: 'identity-mismatch' }
  }
  if (observed.work.state !== 'idle') {
    return { closed: false, reason: `work-${observed.work.state}` }
  }
  if (current.terminalAutoClose?.kept) {
    return { closed: false, reason: 'kept' }
  }
  if (!isFinalAutomationRunStatus(current.status) || current.terminalAutoClose?.closesAt == null) {
    return { closed: false, reason: 'deadline-unproven' }
  }
  if (!input.wanted()) {
    return { closed: false, reason: 'wanted-false' }
  }
  const executionHostId = observed.workspaceId
    ? host.readExecutionHostId(observed.workspaceId)
    : null
  const launchConfig = observed.launchConfig
    ? persistableAutomationRunLaunchConfig(observed.launchConfig)
    : null
  const connectionLocal = !observed.connectionId || observed.connectionId === 'local'
  if (
    !observed.providerSession ||
    !observed.agent ||
    !observed.workspaceId ||
    !launchConfig ||
    executionHostId !== 'local' ||
    !connectionLocal
  ) {
    return { closed: false, reason: 'history-unproven' }
  }
  const generation = current.terminalAutoClose?.activityGeneration ?? 0
  const inputRevision = host.readTypedInputRevision(observed.ptyId)
  const operationId = current.terminalHistory?.operationId ?? randomUUID()
  const history: AutomationRunTerminalHistory = {
    worktreeId: observed.workspaceId,
    paneKey: observed.paneKey,
    agent: observed.agent,
    providerSession: {
      key: observed.providerSession.key,
      id: observed.providerSession.id,
      ...(observed.providerSession.transcriptPath
        ? { transcriptPath: observed.providerSession.transcriptPath }
        : {}),
      ...(observed.providerSession.cwd ? { cwd: observed.providerSession.cwd } : {}),
      ...(observed.providerSession.effort ? { effort: observed.providerSession.effort } : {}),
      ...(observed.providerSession.permissionMode
        ? { permissionMode: observed.providerSession.permissionMode }
        : {})
    },
    launchConfig,
    ptyId: observed.ptyId,
    incarnationId: observed.incarnationId ?? undefined,
    executionHostId,
    ...(observed.connectionId !== undefined ? { connectionId: observed.connectionId } : {}),
    ...(current.outputSnapshot?.capturedAt !== undefined
      ? { outputCapturedAt: current.outputSnapshot.capturedAt }
      : {}),
    operationId,
    state: 'archived'
  }
  if (!(await input.persistHistory(history))) {
    return { closed: false, reason: 'persist-failed' }
  }
  if (!stillWanted(host, input, generation, inputRevision)) {
    return { closed: false, reason: 'changed-after-persist' }
  }
  const incarnationId = observed.incarnationId
  if (!incarnationId) {
    return { closed: false, reason: 'identity-mismatch' }
  }
  const claim: AutomationRunTerminalClosingClaim = {
    ptyId: observed.ptyId,
    incarnationId,
    operationId
  }
  let token: AutomationRunTerminalClosingToken | null = null
  let stopped = false
  try {
    stopped = await host.stopAndWait(observed.ptyId, {
      keepHistory: true,
      expectedIncarnationId: incarnationId,
      admit: () => {
        if (!stillWanted(host, { ...input, expected }, generation, inputRevision)) {
          return false
        }
        token = acquireAutomationRunTerminalClosing(claim)
        return token !== null
      }
    })
  } catch (error) {
    if (token) {
      releaseAutomationRunTerminalClosing(token)
    }
    return {
      closed: false,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
  if (!stopped) {
    if (token) {
      releaseAutomationRunTerminalClosing(token)
    }
    return { closed: false, reason: 'stop-refused' }
  }
  const proof = host.readStopProof(observed.ptyId)
  if (proof !== 'exited') {
    if (token) {
      releaseAutomationRunTerminalClosing(token)
    }
    return { closed: false, reason: `stop-${proof}` }
  }
  try {
    const stoppedHistory: AutomationRunTerminalHistory = { ...history, state: 'stopped' }
    if (!(await input.persistHistory(stoppedHistory))) {
      return { closed: true, history, stopped: true, retired: false }
    }
    let retired = false
    try {
      retired = await host.retireExitedSurface(input.expected)
    } catch {
      retired = false
    }
    const finalHistory: AutomationRunTerminalHistory = {
      ...stoppedHistory,
      state: retired ? 'retired' : 'stopped'
    }
    if (retired && !(await input.persistHistory(finalHistory))) {
      return { closed: true, history: stoppedHistory, stopped: true, retired: false }
    }
    return { closed: true, history: finalHistory, stopped: true, retired }
  } finally {
    if (token) {
      releaseAutomationRunTerminalClosing(token)
    }
  }
}
