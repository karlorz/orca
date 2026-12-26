import { afterEach, expect, it, vi } from 'vitest'
import type {
  AutomationRun,
  AutomationRunTerminalHistory
} from '../../../shared/automations/history/automation-run'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../../shared/orchestration/workers/worker-auto-close'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { AutomationChatAutoClose } from '../automation-chat-auto-close'
import { observeAutomationRunTerminal } from './automation-run-terminal-observation'
import { closeAutomationRunTerminal } from './close-automation-run-terminal'
import type { CloseAutomationRunTerminalHost } from './close-automation-run-terminal'
import { localAutomationRunRecoveryOriginAllowed } from './automation-run-terminal-recovery'
import { isAutomationRunTerminalClosing } from './automation-run-terminal-closing'
import {
  hasAutomationRunTerminalInputReservation,
  releaseAutomationRunTerminalInput,
  reserveAutomationRunTerminalInput
} from './automation-run-terminal-input-reservation'

afterEach(() => {
  releaseAutomationRunTerminalInput('pty-1')
  vi.useRealTimers()
})

function doneRow(): AgentStatusIpcPayload {
  return {
    state: 'done',
    prompt: '',
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 1,
    paneKey: 'tab:pane',
    runId: 'run-1',
    providerSessionOnly: false,
    agentType: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    launchConfig: { agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm' } },
    backgroundCommands: [],
    subagents: []
  }
}

function fixture(stopProof: 'exited' | 'live' | 'unverifiable' = 'exited') {
  const store = {
    run: {
      id: 'run-1',
      automationId: 'auto-1',
      title: 'Nightly',
      scheduledFor: 1_000,
      status: 'completed',
      trigger: 'manual',
      workspaceId: 'ws-1',
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty-1',
      outputSnapshot: null,
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: 1_000,
      dispatchedAt: 1_000,
      createdAt: 1_000
    } as AutomationRun,
    listAutomationRuns: () => [store.run],
    updateAutomationRunChatAutoClose: () => null,
    updateAutomationRunTerminalAutoClose: (
      _target: AutomationRun,
      lifecycle: AutomationRun['terminalAutoClose'] | null
    ) => {
      const { terminalAutoClose: _dropped, ...rest } = store.run
      store.run = lifecycle ? { ...rest, terminalAutoClose: lifecycle } : rest
      return store.run
    },
    flushPendingOrThrowAsync: async () => {}
  }
  const persistStates: string[] = []
  const stops: { keepHistory: true; expectedIncarnationId: string }[] = []
  let retireCalls = 0
  const live = { alive: true }
  const closeHost: CloseAutomationRunTerminalHost = {
    getTerminalHandleForPaneKey: () => (live.alive ? 'h-1' : null),
    getTerminalPtyIdForHandle: () => 'pty-1',
    getAgentStatusRowsForPane: () => [doneRow()],
    getLivePtyForHandle: () =>
      live.alive
        ? { pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' } }
        : null,
    hasHeldInput: (ptyId) => hasAutomationRunTerminalInputReservation(ptyId),
    subprocessState: () => 'none',
    readExecutionHostId: () => 'local',
    canRecoverHistory: (origin) => localAutomationRunRecoveryOriginAllowed(origin),
    readRecoveryAccount: () => ({ accountId: 'acct-1' }),
    stopAndWait: async (_ptyId, opts) => {
      stops.push(opts)
      if (!opts.admit()) {
        return false
      }
      return true
    },
    retireExitedSurface: async () => {
      retireCalls += 1
      live.alive = false
      return true
    },
    readTypedInputRevision: () => 0,
    readCurrentRun: (runId) => (runId === store.run.id ? store.run : null),
    readStopProof: () => stopProof
  }
  let clock = 10_000
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    {
      now: () => clock,
      persist: async () => {},
      isThreadLinked: () => false,
      publishedWork: () => ({ working: false, actionablePrompts: [] }),
      closeChat: async () => 'unknown' as const,
      enableTerminalAutoClose: true,
      observeRunTerminal: (expected) =>
        observeAutomationRunTerminal(closeHost, expected) ?? null,
      closeRunTerminal: (input) =>
        closeAutomationRunTerminal(closeHost, {
          ...input,
          persistHistory: async (h: AutomationRunTerminalHistory) => {
            persistStates.push(h.state)
            store.run = { ...store.run, terminalHistory: h }
            return true
          }
        })
    }
  )
  return {
    store,
    closer,
    persistStates,
    stops,
    get retireCalls() {
      return retireCalls
    },
    advanceClock: (ms: number) => {
      clock += ms
    }
  }
}

async function drain(): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    await Promise.resolve()
  }
}

it('drives the real retirement pipeline after 120s when the isolated flag is injected', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  f.closer.start()
  await f.closer.trackTerminal('run-1', {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1'
  })
  expect(f.store.run.terminalAutoClose?.closesAt).toBe(10_000 + WORKER_AUTO_CLOSE_GRACE_MS)
  f.advanceClock(WORKER_AUTO_CLOSE_GRACE_MS)
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  await drain()
  expect(f.stops).toHaveLength(1)
  expect(f.stops[0]).toMatchObject({ keepHistory: true, expectedIncarnationId: 'inc-1' })
  expect(f.persistStates).toEqual(['archived', 'stopped', 'retired'])
  expect(f.retireCalls).toBe(1)
  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})

it('Keep set during the injected countdown prevents any real stop or retire', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  f.closer.start()
  await f.closer.trackTerminal('run-1', {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1'
  })
  await f.closer.setTerminalKeptOpen('run-1', true)
  f.advanceClock(WORKER_AUTO_CLOSE_GRACE_MS * 2)
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS * 2)
  await drain()
  expect(f.stops).toHaveLength(0)
  expect(f.retireCalls).toBe(0)
  expect(f.persistStates).toEqual([])
  expect(f.store.run.terminalAutoClose?.kept).toBe(true)
  f.closer.stop()
})

it('held input reservation blocks arming until released on the real observation path', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  f.closer.start()
  reserveAutomationRunTerminalInput('pty-1')
  await f.closer.trackTerminal('run-1', {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1'
  })
  expect(f.store.run.terminalAutoClose?.closesAt).toBeNull()
  releaseAutomationRunTerminalInput('pty-1')
  f.closer.finish('run-1')
  expect(f.store.run.terminalAutoClose?.closesAt).toBe(10_000 + WORKER_AUTO_CLOSE_GRACE_MS)
  f.closer.stop()
})

it('refuses real stop retirement when stopAndWait proves not exited', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('unverifiable')
  f.closer.start()
  await f.closer.trackTerminal('run-1', {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1'
  })
  f.advanceClock(WORKER_AUTO_CLOSE_GRACE_MS)
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  await drain()
  expect(f.retireCalls).toBe(0)
  expect(f.store.run.terminalHistory?.state).toBe('archived')
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})
