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

function fixture(
  stopProof: 'exited' | 'live' | 'unverifiable' | 'missing' = 'exited',
  persist: () => Promise<void> = async () => {}
) {
  const plan: {
    stopProof: 'exited' | 'live' | 'unverifiable' | 'missing'
    failNextPersistState: AutomationRunTerminalHistory['state'] | null
    failNextRetire: boolean
  } = { stopProof, failNextPersistState: null, failNextRetire: false }
  const proofReads: string[] = []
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
      live.alive ? { pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' } } : null,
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
    retireExitedSurface: async (_expected, admit) => {
      retireCalls += 1
      if (admit && !admit()) {
        return false
      }
      if (plan.failNextRetire) {
        plan.failNextRetire = false
        return false
      }
      live.alive = false
      return true
    },
    readTypedInputRevision: () => 0,
    readCurrentRun: (runId) => (runId === store.run.id ? store.run : null),
    readStopProof: () => {
      proofReads.push(plan.stopProof)
      return plan.stopProof
    }
  }
  let clock = 10_000
  const closer = new AutomationChatAutoClose(store, {} as never, {
    now: () => clock,
    persist,
    isThreadLinked: () => false,
    publishedWork: () => ({ working: false, actionablePrompts: [] }),
    closeChat: async () => 'unknown' as const,
    enableTerminalAutoClose: true,
    isRunTerminalEligible: () => true,
    observeRunTerminal: (expected) => observeAutomationRunTerminal(closeHost, expected) ?? null,
    closeRunTerminal: (input) =>
      closeAutomationRunTerminal(closeHost, {
        ...input,
        persistHistory: async (h: AutomationRunTerminalHistory) => {
          persistStates.push(h.state)
          if (plan.failNextPersistState === h.state) {
            plan.failNextPersistState = null
            return false
          }
          store.run = { ...store.run, terminalHistory: h }
          return true
        }
      })
  })
  return {
    store,
    closer,
    persistStates,
    stops,
    plan,
    live,
    proofReads,
    get retireCalls() {
      return retireCalls
    },
    advanceClock: (ms: number) => {
      clock += ms
    }
  }
}

function historySeed(state: 'archived' | 'stopped'): AutomationRunTerminalHistory {
  return {
    worktreeId: 'ws-1',
    paneKey: 'tab:pane',
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    launchConfig: { agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm' } },
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    executionHostId: 'local',
    accountId: 'acct-1',
    operationId: 'op-stopped-1',
    state
  }
}

function seedUnobservedRun(f: ReturnType<typeof fixture>, state: 'archived' | 'stopped'): void {
  f.store.run = { ...f.store.run, terminalHistory: historySeed(state) }
  f.store.updateAutomationRunTerminalAutoClose(f.store.run, {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    workspaceId: 'ws-1',
    closesAt: 10_000,
    kept: false,
    activityGeneration: 0,
    firstEnableGraceVersion: 1
  })
  f.live.alive = false
}

function trackRunTerminal(f: ReturnType<typeof fixture>): Promise<void> {
  return f.closer.trackTerminal('run-1', {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1'
  })
}

async function drain(): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    await Promise.resolve()
  }
}

it('drives the real retirement pipeline after 120s when the isolated flag is injected', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let releasePersist!: () => void
  let enteredPersist!: () => void
  const heldPersist = new Promise<void>((resolve) => {
    releasePersist = resolve
  })
  const persistEntered = new Promise<void>((resolve) => {
    enteredPersist = resolve
  })
  const f = fixture('exited', async () => {
    enteredPersist()
    await heldPersist
  })
  f.closer.start()
  const tracked = f.closer.trackTerminal('run-1', {
    paneKey: 'tab:pane',
    ptyId: 'pty-1',
    incarnationId: 'inc-1'
  })
  await persistEntered
  expect(f.store.run.terminalAutoClose?.closesAt).toBeNull()
  releasePersist()
  await tracked
  await vi.advanceTimersByTimeAsync(0)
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

it('retains terminal lifecycle and retries after false layout retirement until retired', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  f.plan.failNextRetire = true
  f.closer.start()
  await trackRunTerminal(f)
  f.advanceClock(WORKER_AUTO_CLOSE_GRACE_MS)
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  await drain()

  expect(f.retireCalls).toBe(1)
  expect(f.live.alive).toBe(true)
  expect(f.store.run.terminalHistory?.state).toBe('stopped')
  expect(f.store.run.terminalAutoClose?.paneKey).toBe('tab:pane')
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)

  f.advanceClock(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await drain()

  expect(f.retireCalls).toBe(2)
  expect(f.live.alive).toBe(false)
  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})

it('retains terminal lifecycle and retries after stopped history persist fails', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  f.plan.failNextPersistState = 'stopped'
  f.closer.start()
  await trackRunTerminal(f)
  f.advanceClock(WORKER_AUTO_CLOSE_GRACE_MS)
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  await drain()

  expect(f.persistStates).toEqual(['archived', 'stopped'])
  expect(f.stops).toHaveLength(1)
  expect(f.retireCalls).toBe(0)
  expect(f.store.run.terminalHistory?.state).toBe('archived')
  expect(f.store.run.terminalAutoClose?.paneKey).toBe('tab:pane')
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)

  f.advanceClock(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await drain()

  expect(f.retireCalls).toBe(1)
  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})

it('retains lifecycle after normal retired-persist failure and clears it on replay retry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  f.plan.failNextPersistState = 'retired'
  f.closer.start()
  await trackRunTerminal(f)
  f.advanceClock(WORKER_AUTO_CLOSE_GRACE_MS)
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  await drain()

  expect(f.persistStates).toEqual(['archived', 'stopped', 'retired'])
  expect(f.retireCalls).toBe(1)
  expect(f.live.alive).toBe(false)
  expect(f.store.run.terminalHistory?.state).toBe('stopped')
  expect(f.store.run.terminalAutoClose?.paneKey).toBe('tab:pane')
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)

  f.advanceClock(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await drain()

  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.persistStates.at(-1)).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})

it('retains lifecycle after replay retired-persist failure and clears it on later retry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  seedUnobservedRun(f, 'stopped')
  f.plan.failNextPersistState = 'retired'
  await f.closer.sweep()
  await drain()

  expect(f.persistStates).toEqual(['retired'])
  expect(f.retireCalls).toBe(1)
  expect(f.store.run.terminalHistory?.state).toBe('stopped')
  expect(f.store.run.terminalAutoClose?.closesAt).toBe(10_000)
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)

  f.advanceClock(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await drain()

  expect(f.retireCalls).toBe(2)
  expect(f.persistStates).toEqual(['retired', 'retired'])
  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})

it('routes unobserved due stopped history on sweep through guarded replay and retains lifecycle until retired', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  seedUnobservedRun(f, 'stopped')
  f.plan.stopProof = 'unverifiable'

  await f.closer.sweep()
  await drain()

  expect(f.proofReads).toEqual(['unverifiable'])
  expect(f.retireCalls).toBe(0)
  expect(f.persistStates).toEqual([])
  expect(f.store.run.terminalHistory?.state).toBe('stopped')
  expect(f.store.run.terminalAutoClose?.closesAt).toBe(10_000)

  f.plan.stopProof = 'exited'
  f.advanceClock(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await drain()

  expect(f.retireCalls).toBe(1)
  expect(f.persistStates).toEqual(['retired'])
  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  expect(isAutomationRunTerminalClosing('pty-1', 'inc-1')).toBe(false)
  f.closer.stop()
})

it('routes unobserved due archived history on sweep through guarded replay to retirement', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = fixture('exited')
  seedUnobservedRun(f, 'archived')

  await f.closer.sweep()
  await drain()

  expect(f.proofReads.length).toBeGreaterThan(0)
  expect(f.proofReads.every((proof) => proof === 'exited')).toBe(true)
  expect(f.retireCalls).toBe(1)
  expect(f.persistStates).toEqual(['stopped', 'retired'])
  expect(f.store.run.terminalHistory?.state).toBe('retired')
  expect(f.store.run.terminalAutoClose).toBeUndefined()
  f.closer.stop()
})
