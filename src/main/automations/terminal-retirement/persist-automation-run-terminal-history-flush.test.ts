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

it('calls persist and flush on the store receiver', async () => {
  const store = {
    seen: 0,
    persistAutomationRunTerminalHistory(
      this: { seen: number },
      _run: { id: string; automationId: string },
      next: typeof history
    ) {
      if (this.seen === undefined) {
        throw new Error('detached')
      }
      this.seen += 1
      return { terminalHistory: next }
    },
    async flushPendingOrThrowAsync(this: { seen: number }) {
      if (this.seen === undefined) {
        throw new Error('detached')
      }
      this.seen += 1
    }
  }
  const ok = await persistAutomationRunTerminalHistoryDurably(
    store,
    { id: 'run-1', automationId: 'auto-1' },
    history
  )
  expect(ok).toBe(true)
  expect(store.seen).toBe(2)
})

it('returns false when persist throws on the store receiver', async () => {
  const proto = {
    persistAutomationRunTerminalHistory(this: { mark: string }) {
      if (this.mark !== 'store') {
        throw new Error('detached')
      }
      throw new Error('disk')
    },
    async flushPendingOrThrowAsync() {}
  }
  const store = Object.create(proto) as typeof proto & { mark: string }
  store.mark = 'store'
  const ok = await persistAutomationRunTerminalHistoryDurably(
    store,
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
