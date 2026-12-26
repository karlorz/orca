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
  if (!store) {
    return false
  }
  if (
    typeof store.persistAutomationRunTerminalHistory !== 'function' ||
    typeof store.flushPendingOrThrowAsync !== 'function'
  ) {
    return false
  }
  const persist = store.persistAutomationRunTerminalHistory
  const flush = store.flushPendingOrThrowAsync
  try {
    const updated = persist.call(store, run, history)
    if (
      !updated?.terminalHistory ||
      updated.terminalHistory.operationId !== history.operationId ||
      updated.terminalHistory.state !== history.state
    ) {
      return false
    }
    await flush.call(store, { drainToStableGeneration: true })
    return true
  } catch {
    return false
  }
}
