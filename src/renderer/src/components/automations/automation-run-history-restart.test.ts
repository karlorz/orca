import { expect, it } from 'vitest'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { automationRunHistorySleepingRecord } from './runs/automation-run-resume-target'

it('rebuilds the original provider resume recipe from serialized detached history', () => {
  const run = JSON.parse(
    JSON.stringify({
      id: 'run-1',
      terminalHistory: {
        worktreeId: 'wt-1',
        paneKey: 'tab:leaf',
        agent: 'claude',
        providerSession: {
          key: 'session_id',
          id: 'sess-seed',
          transcriptPath: '/tmp/sess-seed.jsonl'
        },
        launchConfig: { agentArgs: '--resume sess-seed', agentEnv: {} },
        executionHostId: 'local',
        operationId: 'op-1',
        state: 'retired',
        outputCapturedAt: 9
      }
    })
  ) as Pick<AutomationRun, 'id' | 'terminalHistory'>
  const record = automationRunHistorySleepingRecord(run)
  expect(record?.providerSession.id).toBe('sess-seed')
  expect(record?.providerSession.transcriptPath).toBe('/tmp/sess-seed.jsonl')
  expect(record?.launchConfig?.agentArgs).toBe('--resume sess-seed')
  expect(record?.worktreeId).toBe('wt-1')
})
