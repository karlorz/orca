import { expect, it } from 'vitest'
import {
  automationRunTerminalHistoryTarget,
  observeAutomationRunTerminal,
  type AutomationRunTerminalObservationHost
} from './automation-run-terminal-observation'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'

const expected = {
  paneKey: 'tab:leaf',
  workspaceId: 'ws-1',
  ptyId: 'pty-1',
  incarnationId: 'inc-1'
}

function statusRow(
  row: Partial<AgentStatusIpcPayload> & Pick<AgentStatusIpcPayload, 'state'>
): AgentStatusIpcPayload {
  return {
    prompt: '',
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 1,
    paneKey: 'tab:leaf',
    ...row
  }
}

function host(
  overrides: Partial<AutomationRunTerminalObservationHost> = {}
): AutomationRunTerminalObservationHost {
  return {
    getTerminalHandleForPaneKey: () => 'term_1',
    getTerminalPtyIdForHandle: () => 'pty-1',
    getAgentStatusRowsForPane: () => [
      statusRow({
        state: 'done',
        providerSessionOnly: false,
        paneKey: 'tab:leaf',
        agentType: 'claude',
        providerSession: { key: 'session_id', id: 'sess-1' },
        launchConfig: { agentArgs: '', agentEnv: {} },
        backgroundCommands: [],
        subagents: []
      })
    ],
    getLivePtyForHandle: () => ({
      pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' }
    }),
    hasHeldInput: () => false,
    subprocessState: () => 'none',
    readExecutionHostId: () => 'local',
    ...overrides
  }
}

it('observes a matching idle pane', () => {
  const observed = observeAutomationRunTerminal(host(), expected)
  expect(observed?.work.state).toBe('idle')
  expect(observed?.providerSession).toEqual({ key: 'session_id', id: 'sess-1' })
})

it('returns unknown work when IPC rows omit subprocess fields', () => {
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: 'tab:leaf',
            agentType: 'claude',
            providerSession: { key: 'session_id', id: 'sess-1' }
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('unknown')
  expect(
    observeAutomationRunTerminal(host({ getAgentStatusRowsForPane: () => [] }), expected)?.work
      .state
  ).toBe('unknown')
})

it('returns null when incarnation is missing or replaced', () => {
  expect(observeAutomationRunTerminal(host(), { ...expected, incarnationId: null })).toBeNull()
  expect(
    observeAutomationRunTerminal(
      host({
        getLivePtyForHandle: () => ({
          pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-2' }
        })
      }),
      expected
    )
  ).toBeNull()
})

it('reports busy for working or waiting rows', () => {
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({ state: 'working', providerSessionOnly: false, paneKey: 'tab:leaf' })
        ]
      }),
      expected
    )?.work.state
  ).toBe('busy')
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({ state: 'waiting', providerSessionOnly: false, paneKey: 'tab:leaf' })
        ]
      }),
      expected
    )?.work.actionablePrompt
  ).toBe(true)
})

it('reports unknown when no status rows exist', () => {
  expect(
    observeAutomationRunTerminal(host({ getAgentStatusRowsForPane: () => [] }), expected)?.work
      .state
  ).toBe('unknown')
})

it('reports unknown for provider-session-only rows, not vacuous idle', () => {
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: true,
            providerSession: { key: 'session_id', id: 'sess-1' }
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('unknown')
})

it('reports unknown when a done row omits pane identity', () => {
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: '',
            agentType: 'claude',
            providerSession: { key: 'session_id', id: 'sess-1' }
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('unknown')
})

it('reports unknown for stale rows that name another pane or run', () => {
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: 'tab:other',
            agentType: 'claude',
            providerSession: { key: 'session_id', id: 'sess-1' }
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('unknown')
})

it('treats getAgentStatusRowsForPane backgroundCommands, live subagents, and background-wait as live work', () => {
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: 'tab:leaf',
            backgroundCommands: ['pnpm test']
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('busy')
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: 'tab:leaf',
            subagents: [{ id: 'child-1', state: 'working', startedAt: 1 }]
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('busy')
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'working',
            workingMode: 'monitoring',
            providerSessionOnly: false,
            paneKey: 'tab:leaf',
            backgroundCommands: ['sleep 10'],
            mainAgent: { state: 'done', stateStartedAt: 2, outcome: 'success' }
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('busy')
})

it('reports busy for held input and live subprocess facts', () => {
  expect(
    observeAutomationRunTerminal(host({ hasHeldInput: () => true }), expected)?.work.state
  ).toBe('busy')
  expect(
    observeAutomationRunTerminal(host({ subprocessState: () => 'live' }), expected)?.work.state
  ).toBe('busy')
  expect(
    observeAutomationRunTerminal(host({ subprocessState: () => 'unknown' }), expected)?.work.state
  ).toBe('unknown')
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: 'tab:leaf',
            backgroundCommands: ['pnpm test']
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('busy')
  expect(
    observeAutomationRunTerminal(
      host({
        getAgentStatusRowsForPane: () => [
          statusRow({
            state: 'done',
            providerSessionOnly: false,
            paneKey: 'tab:leaf',
            subagents: [{ id: 'child-1', state: 'unverifiable', startedAt: 1 }]
          })
        ]
      }),
      expected
    )?.work.state
  ).toBe('unknown')
})

it('returns null when the live PTY is a split sibling or another workspace', () => {
  expect(
    observeAutomationRunTerminal(
      host({ getLivePtyForHandle: () => ({ pty: { ptyId: 'pty-split', worktreeId: 'ws-1' } }) }),
      expected
    )
  ).toBeNull()
  expect(
    observeAutomationRunTerminal(
      host({ getLivePtyForHandle: () => ({ pty: { ptyId: 'pty-1', worktreeId: 'ws-other' } }) }),
      expected
    )
  ).toBeNull()
})

it('reads the durable history target from the run after the live pane is gone', () => {
  const history = {
    worktreeId: 'ws-1',
    paneKey: 'tab:leaf',
    agent: 'claude',
    providerSession: { key: 'session_id' as const, id: 'sess-1' },
    outputCapturedAt: 9,
    operationId: 'op-1',
    state: 'retired' as const
  }
  expect(automationRunTerminalHistoryTarget({ terminalHistory: history })).toEqual(history)
  expect(automationRunTerminalHistoryTarget({})).toBeNull()
})
