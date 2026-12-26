import { expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import { persistAutomationRunTerminalHistory } from '../../persistence/scheduling-automations/automation-run-chat-auto-close'
import type { AutomationRunOperations } from '../../persistence/scheduling-automations/automation-run-operations'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'

function terminalRun(): AutomationRun {
  return {
    id: 'run-term',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'completed',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: 'tab:leaf',
    terminalPtyId: 'pty-1',
    outputSnapshot: {
      format: 'plain_text',
      content: 'seeded assistant reply',
      capturedAt: 9,
      truncated: false
    },
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: 1_000,
    createdAt: 1_000,
    terminalAutoClose: {
      paneKey: 'tab:leaf',
      ptyId: 'pty-1',
      incarnationId: 'inc-1',
      workspaceId: 'ws-1',
      closesAt: 1,
      kept: false,
      activityGeneration: 0
    }
  }
}

it('reopens the original provider conversation from detached history after a JSON restart', () => {
  const operations: AutomationRunOperations = {
    state: { automations: [], automationRuns: [terminalRun()] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const history = {
    worktreeId: 'ws-1',
    paneKey: 'tab:leaf',
    agent: 'claude',
    providerSession: {
      key: 'session_id' as const,
      id: 'sess-seed',
      transcriptPath: '/tmp/sess-seed.jsonl'
    },
    launchConfig: { agentArgs: '--resume sess-seed', agentEnv: {} },
    executionHostId: 'local',
    connectionId: null,
    outputCapturedAt: 9,
    operationId: 'op-restart',
    state: 'stopped' as const
  }
  persistAutomationRunTerminalHistory(operations, terminalRun(), history)
  const dropped = {
    ...operations.state.automationRuns[0],
    terminalAutoClose: undefined
  }
  operations.state.automationRuns = [dropped]
  const serialized = JSON.parse(JSON.stringify(operations.state.automationRuns[0])) as AutomationRun
  expect(serialized.terminalHistory).toEqual(history)
  expect(pruneAutomationRuns([serialized], 0).map((run) => run.id)).toEqual(['run-term'])
  expect(serialized.terminalHistory?.providerSession.id).toBe('sess-seed')
  expect(serialized.terminalHistory?.launchConfig?.agentArgs).toBe('--resume sess-seed')
  expect(serialized.outputSnapshot?.content).toBe('seeded assistant reply')
})
