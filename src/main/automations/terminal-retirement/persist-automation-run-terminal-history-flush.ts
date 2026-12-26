import type {
  AutomationRun,
  AutomationRunTerminalHistory
} from '../../../shared/automations/history/automation-run'

export type AutomationRunTerminalHistoryStore = {
  persistAutomationRunTerminalHistory?(
    run: Pick<AutomationRun, 'id' | 'automationId'>,
    history: AutomationRunTerminalHistory
  ): { terminalHistory?: AutomationRunTerminalHistory } | null
  flushPendingOrThrowAsync?(opts: { drainToStableGeneration: boolean }): Promise<void>
}

export async function persistAutomationRunTerminalHistoryDurably(
  store: AutomationRunTerminalHistoryStore | null | undefined,
  run: Pick<AutomationRun, 'id' | 'automationId'>,
  history: AutomationRunTerminalHistory
): Promise<boolean> {
  const persist = store?.persistAutomationRunTerminalHistory
  const flush = store?.flushPendingOrThrowAsync
  if (typeof persist !== 'function' || typeof flush !== 'function') {
    return false
  }
  const updated = persist(run, history)
  if (
    !updated?.terminalHistory ||
    updated.terminalHistory.operationId !== history.operationId ||
    updated.terminalHistory.state !== history.state
  ) {
    return false
  }
  try {
    await flush({ drainToStableGeneration: false })
    return true
  } catch {
    return false
  }
}
