import { expect, it } from 'vitest'
import { persistAutomationRunTerminalHistoryDurably } from './persist-automation-run-terminal-history-flush'

const history = {
  worktreeId: 'ws-1',
  paneKey: 'tab:leaf',
  agent: 'claude',
  providerSession: { key: 'session_id' as const, id: 'sess-1' },
  launchConfig: { agentArgs: '', agentEnv: {} },
  executionHostId: 'local',
  operationId: 'op-1',
  state: 'archived' as const
}

it('returns false when the durability flush API is missing', async () => {
  const ok = await persistAutomationRunTerminalHistoryDurably(
    {
      persistAutomationRunTerminalHistory: () => ({ terminalHistory: history })
    },
    { id: 'run-1', automationId: 'auto-1' },
    history
  )
  expect(ok).toBe(false)
})

it('returns false when persist writes but flush throws', async () => {
  const ok = await persistAutomationRunTerminalHistoryDurably(
    {
      persistAutomationRunTerminalHistory: () => ({ terminalHistory: history }),
      flushPendingOrThrowAsync: async () => {
        throw new Error('disk')
      }
    },
    { id: 'run-1', automationId: 'auto-1' },
    history
  )
  expect(ok).toBe(false)
})
