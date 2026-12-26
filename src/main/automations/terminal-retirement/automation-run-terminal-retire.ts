import type { AutomationRunTerminalHistory } from '../../../shared/automations/history/automation-run'
import {
  releaseAutomationRunTerminalClosing,
  type AutomationRunTerminalClosingToken
} from './automation-run-terminal-closing'
import type {
  CloseAutomationRunTerminalHost,
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './close-automation-run-terminal'
import {
  normalRetireRowAdmitted,
  recoveryStillAuthorized,
  type AutomationRunRecoveryOrigin
} from './automation-run-terminal-recovery'

export async function finalizeStoppedAutomationRunTerminal(
  host: Pick<
    CloseAutomationRunTerminalHost,
    'readStopProof' | 'retireExitedSurface' | 'readCurrentRun' | 'canRecoverHistory'
  >,
  args: {
    input: CloseAutomationRunTerminalInput
    origin: AutomationRunRecoveryOrigin
    history: AutomationRunTerminalHistory
    incarnationId: string
    token: AutomationRunTerminalClosingToken | null
  }
): Promise<CloseAutomationRunTerminalResult> {
  const { input, origin, history, incarnationId, token } = args
  const admitRetire = (): boolean =>
    recoveryStillAuthorized(host, origin) &&
    input.wanted() &&
    host.readStopProof(input.expected.ptyId, incarnationId) === 'exited' &&
    normalRetireRowAdmitted(host, {
      current: host.readCurrentRun(input.run.id, input.run.automationId),
      origin,
      history: { ...history, state: 'stopped' },
      wanted: input.wanted
    })
  try {
    const proof = host.readStopProof(input.expected.ptyId, incarnationId)
    if (proof !== 'exited') {
      return { closed: false, reason: `stop-${proof}` }
    }
    if (!recoveryStillAuthorized(host, origin) || !input.wanted()) {
      return { closed: false, reason: 'changed-after-stop' }
    }
    const stoppedHistory: AutomationRunTerminalHistory = { ...history, state: 'stopped' }
    if (!(await input.persistHistory(stoppedHistory))) {
      return { closed: true, history, stopped: true, retired: false }
    }
    if (!admitRetire()) {
      return { closed: false, reason: 'changed-before-retire' }
    }
    let retired = false
    try {
      retired = await host.retireExitedSurface(input.expected, admitRetire)
    } catch {
      retired = false
    }
    if (!retired && !admitRetire()) {
      return { closed: false, reason: 'changed-before-retire' }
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
