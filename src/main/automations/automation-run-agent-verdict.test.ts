import { describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../shared/automations-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { readAutomationRunAgentCompletion } from './automation-run-agent-verdict'
import { createRuntimeAutomationRunTerminalObserver } from './observation/runtime-terminal-run-observer'

function makeRun(): AutomationRun {
  return {
    id: 'run',
    automationId: 'automation',
    title: 'Review',
    scheduledFor: 10,
    status: 'dispatched',
    trigger: 'scheduled',
    workspaceId: 'workspace',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab',
    terminalPaneKey: 'tab:leaf',
    terminalPtyId: 'pty',
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: Date.parse('2026-11-30T00:00:00Z') - 100,
    dispatchedAt: Date.parse('2026-11-30T00:00:00Z') - 50,
    createdAt: Date.parse('2026-11-30T00:00:00Z') - 200
  }
}
function makeRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab:leaf',
    terminalHandle: 'handle',
    connectionId: null,
    worktreeId: 'workspace',
    state: 'done',
    agentType: 'grok',
    prompt: 'Review',
    receivedAt: Date.parse('2026-11-30T00:00:00Z'),
    stateStartedAt: Date.parse('2026-11-30T00:00:00Z'),
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      stateStartedAt: Date.parse('2026-11-30T00:00:00Z')
    },
    ...overrides
  }
}

describe('owning host automation verdict', () => {
  it('reads a recorded failure from the canonical pane row', () => {
    expect(readAutomationRunAgentCompletion(makeRun(), 'handle', [makeRow()])).toEqual({
      status: 'dispatch_failed',
      error: 'Automation agent reported a failed turn.'
    })
  })

  it.each([
    { restoredUnconfirmed: true },
    { providerSessionOnly: true },
    {
      sessionBoundary: true,
      mainAgent: { state: 'done', stateStartedAt: Date.parse('2026-11-30T00:00:00Z') }
    },
    { terminalHandle: 'other-handle' },
    { worktreeId: 'other-workspace' },
    { paneKey: 'other-pane', terminalHandle: undefined },
    { evidenceObservedAt: 1 },
    { mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 } },
    { mainAgent: { state: 'working', stateStartedAt: Date.parse('2026-11-30T00:00:00Z') } }
  ] satisfies Partial<AgentStatusIpcPayload>[])(
    'does not spend unrelated or stale evidence: %j',
    (overrides) => {
      expect(
        readAutomationRunAgentCompletion(makeRun(), 'handle', [makeRow(overrides)])
      ).toBeUndefined()
    }
  )

  it('does not accept a different provider session', () => {
    const run = { ...makeRun(), providerSessionId: 'current-session' }
    expect(
      readAutomationRunAgentCompletion(run, 'handle', [
        makeRow({ providerSession: { id: 'other-session', key: 'session_id' } })
      ])
    ).toBeUndefined()
  })

  it('retains a recorded same-turn failure through the shutdown boundary', () => {
    expect(
      readAutomationRunAgentCompletion(makeRun(), 'handle', [makeRow({ sessionBoundary: true })])
        ?.status
    ).toBe('dispatch_failed')
  })

  it('makes satisfied terminal idle fail with recorded failure', async () => {
    const waitForTerminal = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ satisfied: true })
    const readStatus = vi.fn(() => [makeRow()])
    const observer = createRuntimeAutomationRunTerminalObserver(
      {
        getTerminalHandleForPaneKey: () => 'handle',
        canOpenRunTerminals: () => true,
        waitForTerminal,
        readTerminal: async () => ({ tail: ['Final provider refusal'] })
      },
      {
        getAgentStatusRowsForPane: readStatus,
        getAcceptedReply: () => undefined,
        subscribeStatusChanges: () => () => {},
        agentCommandsForRun: () => ['grok'],
        readCompletion: (run, handle) => readAutomationRunAgentCompletion(run, handle, readStatus())
      }
    )
    const result = await observer.observeCompletion('handle', {
      signal: new AbortController().signal,
      run: makeRun()
    })
    expect(readStatus).toHaveBeenCalledWith('tab:leaf')
    expect(result.status).toBe('dispatch_failed')
    expect(result.outputSnapshot?.content).toBe('Final provider refusal')
  })
})
