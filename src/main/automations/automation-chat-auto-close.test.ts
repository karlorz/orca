import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type {
  AutomationRun,
  AutomationRunTerminalHistory
} from '../../shared/automations/history/automation-run'
import {
  readWorkerAutoCloseReply,
  WORKER_AUTO_CLOSE_GRACE_MS
} from '../../shared/orchestration/workers/worker-auto-close'
import {
  AutomationChatAutoClose,
  type AutomationChatAutoCloseStore
} from './automation-chat-auto-close'

afterEach(() => {
  vi.useRealTimers()
})

function chatRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'completed',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: 'chat-1',
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: 1_000,
    createdAt: 1_000,
    ...overrides
  }
}

function memoryStore(run: AutomationRun): AutomationChatAutoCloseStore & { run: AutomationRun } {
  const store = {
    run,
    listAutomationRuns: () => [store.run],
    updateAutomationRunChatAutoClose: (
      _target: AutomationRun,
      _sessionId: string,
      lifecycle: AutomationRun['chatAutoClose'] | null
    ) => {
      const { chatAutoClose: _dropped, ...rest } = store.run
      store.run = lifecycle ? { ...rest, chatAutoClose: lifecycle } : rest
      return store.run
    },
    flushPendingOrThrowAsync: async () => {},
    updateAutomationRunTerminalAutoClose: (
      _target: AutomationRun,
      lifecycle: AutomationRun['terminalAutoClose'] | null
    ) => {
      const { terminalAutoClose: _dropped, ...rest } = store.run
      store.run = lifecycle ? { ...rest, terminalAutoClose: lifecycle } : rest
      return store.run
    }
  }
  return store
}

const preSaveLifecycle = {
  sessionId: 'chat-1',
  workspaceId: 'ws-1',
  closesAt: 2_000,
  kept: false,
  graceStartedAt: 1_000,
  activityGeneration: 0
} as const

function host(overrides: ConstructorParameters<typeof AutomationChatAutoClose>[2] = {}) {
  return {
    now: () => 1_500,
    persist: async () => {},
    isThreadLinked: () => false,
    publishedWork: () => ({ working: false, actionablePrompts: [] }),
    closeChat: async () => 'unknown' as const,
    watchWork: () => () => {},
    isRunTerminalEligible: () => true,
    ...overrides
  }
}

it('keeps in-memory Keep open on flush failure, decodes unsaved UI, and recovers from the pre-save snapshot', async () => {
  vi.useFakeTimers()
  const durable = chatRun({ chatAutoClose: { ...preSaveLifecycle } })
  const store = memoryStore(structuredClone(durable))
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      persist: async () => {
        throw new Error('disk full')
      }
    })
  )
  closer.start()
  await expect(closer.setKeptOpen('chat-1', true)).rejects.toBeInstanceOf(OrchestrationError)
  expect(store.run.chatAutoClose?.kept).toBe(true)
  const unsaved = closer.read('chat-1')
  expect(unsaved).toEqual({ kept: true, automation: true, saved: false })
  const decoded = readWorkerAutoCloseReply({ autoClose: unsaved })
  expect(decoded).toEqual({ kept: true, automation: true, saved: false })
  closer.stop()
  const recovered = new AutomationChatAutoClose(
    memoryStore(structuredClone(durable)),
    {} as never,
    host()
  )
  recovered.start()
  expect(recovered.read('chat-1')).toMatchObject({
    kept: false,
    closesAt: new Date(2_000).toISOString()
  })
  recovered.stop()
})

it('acks Keep open after a successful retry and restart from that snapshot', async () => {
  vi.useFakeTimers()
  const store = memoryStore(chatRun({ chatAutoClose: { ...preSaveLifecycle } }))
  let fail = true
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      persist: async () => {
        if (fail) {
          throw new Error('disk full')
        }
      }
    })
  )
  closer.start()
  await expect(closer.setKeptOpen('chat-1', true)).rejects.toBeInstanceOf(OrchestrationError)
  fail = false
  await expect(closer.setKeptOpen('chat-1', true)).resolves.toMatchObject({ kept: true })
  expect(closer.read('chat-1')).toEqual({ kept: true, automation: true })
  const snapshot = structuredClone(store.run)
  closer.stop()
  const restarted = new AutomationChatAutoClose(memoryStore(snapshot), {} as never, host())
  restarted.start()
  expect(restarted.read('chat-1')).toEqual({ kept: true, automation: true })
  restarted.stop()
})

it('keeps terminal Keep unsaved on flush failure and acks after retry plus restart', async () => {
  vi.useFakeTimers()
  const durable = chatRun({
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalPaneKey: 'tab:pane',
    terminalPtyId: 'pty',
    terminalAutoClose: {
      paneKey: 'tab:pane',
      ptyId: 'pty',
      incarnationId: 'inc-1',
      workspaceId: 'ws-1',
      closesAt: 50_000,
      kept: false,
      activityGeneration: 0
    }
  })
  const store = memoryStore(structuredClone(durable))
  let fail = true
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      persist: async () => {
        if (fail) {
          throw new Error('disk full')
        }
      }
    })
  )
  closer.start()
  await expect(closer.setTerminalKeptOpen('run-1', true)).rejects.toBeInstanceOf(OrchestrationError)
  expect(store.run.terminalAutoClose?.kept).toBe(true)
  const unsaved = closer.readTerminal('tab:pane')
  expect(unsaved).toEqual({ kept: true, automation: true, saved: false })
  expect(readWorkerAutoCloseReply({ autoClose: unsaved })).toEqual(unsaved)
  fail = false
  await expect(closer.setTerminalKeptOpen('run-1', true)).resolves.toBe(true)
  expect(closer.readTerminal('tab:pane')).toEqual({ kept: true, automation: true })
  const snapshot = structuredClone(store.run)
  closer.stop()
  const restarted = new AutomationChatAutoClose(memoryStore(snapshot), {} as never, host())
  restarted.start()
  expect(restarted.readTerminal('tab:pane')).toEqual({ kept: true, automation: true })
  restarted.stop()
})

it('invalidates a close in lane when a follow-up starts and finishes, then starts a new 120s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = memoryStore(chatRun())
  const graceStartedAt = 1_000 - WORKER_AUTO_CLOSE_GRACE_MS
  store.run = {
    ...store.run,
    chatAutoClose: {
      sessionId: 'chat-1',
      workspaceId: 'ws-1',
      closesAt: 1_000,
      kept: false,
      graceStartedAt,
      activityGeneration: 0
    }
  }
  let releaseClose: () => void = () => {}
  const hold = new Promise<void>((resolve) => {
    releaseClose = resolve
  })
  let entered: () => void = () => {}
  const enteredClose = new Promise<void>((resolve) => {
    entered = resolve
  })
  let work: { working: boolean; actionablePrompts: unknown[] } | null = {
    working: false,
    actionablePrompts: []
  }
  let cutoff: number | undefined
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => 2_000,
      publishedWork: () => work,
      closeChat: async (input) => {
        cutoff = input.graceStartedAt
        entered()
        await hold
        return input.wanted() ? 'closed' : 'unknown'
      }
    })
  )
  closer.start()
  await vi.runAllTimersAsync()
  await enteredClose
  expect(cutoff).toBe(graceStartedAt)
  work = { working: true, actionablePrompts: [] }
  closer.observeWork('chat-1')
  work = { working: false, actionablePrompts: [] }
  closer.observeWork('chat-1')
  releaseClose()
  await Promise.resolve()
  await Promise.resolve()
  expect(store.run.chatAutoClose?.kept).toBe(false)
  expect(store.run.chatAutoClose?.closesAt).toBe(2_000 + WORKER_AUTO_CLOSE_GRACE_MS)
  expect(store.run.chatAutoClose?.activityGeneration).toBe(1)
  expect(store.run.chatAutoClose?.graceStartedAt).toBe(2_000)
  closer.stop()
})

it('does not arm terminal auto-close unless the host enables it', async () => {
  vi.useFakeTimers()
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: null,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => 5_000,
      observeRunTerminal: () => ({ work: { state: 'idle' } }),
      closeRunTerminal: async () => ({
        closed: true,
        history: {
          worktreeId: 'ws-1',
          paneKey: 'tab:pane',
          agent: 'claude',
          providerSession: { key: 'session_id' as const, id: 'sess-1' },
          operationId: 'op-1',
          state: 'retired' as const
        },
        stopped: true,
        retired: true
      })
    })
  )
  closer.start()
  await vi.runAllTimersAsync()
  expect(store.run.terminalAutoClose?.closesAt).toBeNull()
  closer.stop()
})

it('leaves a terminal countdown untouched when observation is missing', async () => {
  vi.useFakeTimers()
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: 1,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(store, {} as never, host({ now: () => 50_000 }))
  closer.start()
  await vi.runAllTimersAsync()
  expect(store.run.terminalAutoClose?.paneKey).toBe('tab:pane')
  expect(store.run.terminalAutoClose?.closesAt).toBe(1)
  closer.stop()
})

it('arms a 120s terminal countdown when observation is idle and closes through the runtime path', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: null,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  let closed = false
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => 5_000,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state: 'idle' } }),
      closeRunTerminal: async () => {
        closed = true
        return {
          closed: true,
          history: {
            worktreeId: 'ws-1',
            paneKey: 'tab:pane',
            agent: 'claude',
            providerSession: { key: 'session_id' as const, id: 'sess-1' },
            operationId: 'op-1',
            state: 'retired' as const
          },
          stopped: true,
          retired: true
        }
      }
    })
  )
  closer.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.run.terminalAutoClose?.closesAt).toBe(5_000 + WORKER_AUTO_CLOSE_GRACE_MS)
  expect(closer.readTerminal('tab:pane')).toMatchObject({
    kept: false,
    automation: true
  })
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  await Promise.resolve()
  expect(closed).toBe(true)
  expect(store.run.terminalAutoClose).toBeUndefined()
  closer.stop()
})

it('holds automatic close when the busy-reset barrier cannot prove durability', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const durable = chatRun({
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalPaneKey: 'tab:pane',
    terminalPtyId: 'pty',
    terminalAutoClose: {
      paneKey: 'tab:pane',
      ptyId: 'pty',
      incarnationId: 'inc-1',
      workspaceId: 'ws-1',
      closesAt: 5_000,
      kept: false,
      activityGeneration: 0,
      firstEnableGraceVersion: 1
    }
  })
  const store = memoryStore(structuredClone(durable))
  let state: 'idle' | 'busy' = 'busy'
  let closes = 0
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => 5_000,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state } }),
      closeRunTerminal: async () => {
        closes += 1
        return { closed: false, reason: 'runtime-unarmed' }
      },
      persist: async () => {
        throw new Error('disk full')
      }
    })
  )
  closer.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.run.terminalAutoClose).toMatchObject({ closesAt: null, activityGeneration: 1 })
  state = 'idle'
  await closer.sweep()
  expect(store.run.terminalAutoClose?.closesAt).toBeNull()
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  expect(closes).toBe(0)
  closer.stop()

  const recovered = new AutomationChatAutoClose(
    memoryStore(structuredClone(durable)),
    {} as never,
    host({
      now: () => 5_000,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state: 'idle' } })
    })
  )
  recovered.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(recovered.readTerminal('tab:pane')).toMatchObject({
    closesAt: new Date(5_000).toISOString()
  })
  recovered.stop()
})

it('resets a terminal countdown when observation becomes busy', async () => {
  vi.useFakeTimers()
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: 1,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => 50_000,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state: 'busy' } })
    })
  )
  closer.start()
  await vi.runAllTimersAsync()
  expect(store.run.terminalAutoClose?.closesAt).toBeNull()
  expect(store.run.terminalAutoClose?.activityGeneration).toBe(1)
  closer.stop()
})

it('grants legacy deadlines one durable first-enable grace without resetting marked restarts', async () => {
  vi.useFakeTimers()
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: 1,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  let nowMs = 10_000
  let closes = 0
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => nowMs,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state: 'idle' } }),
      closeRunTerminal: async () => {
        closes += 1
        return { closed: false, reason: 'runtime-unarmed' }
      }
    })
  )
  closer.start()
  await vi.advanceTimersByTimeAsync(0)
  const granted = structuredClone(store.run)
  expect(granted.terminalAutoClose).toMatchObject({
    firstEnableGraceVersion: 1,
    closesAt: 10_000 + WORKER_AUTO_CLOSE_GRACE_MS
  })
  expect(closes).toBe(0)
  closer.stop()

  nowMs = 20_000
  const restarted = new AutomationChatAutoClose(
    memoryStore(granted),
    {} as never,
    host({
      now: () => nowMs,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state: 'idle' } })
    })
  )
  restarted.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(restarted.readTerminal('tab:pane')).toMatchObject({
    closesAt: new Date(130_000).toISOString()
  })
  expect(closes).toBe(0)
  restarted.stop()
})

it('blocks remote eligibility and leaves the legacy deadline untouched', async () => {
  vi.useFakeTimers()
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: 1,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      enableTerminalAutoClose: true,
      isRunTerminalEligible: () => false,
      observeRunTerminal: () => ({ work: { state: 'idle' } })
    })
  )
  closer.start()
  await vi.runAllTimersAsync()
  expect(closer.readTerminal('tab:pane')).toBeNull()
  expect(store.run.terminalAutoClose).toMatchObject({ closesAt: 1 })
  expect(store.run.terminalAutoClose?.firstEnableGraceVersion).toBeUndefined()
  closer.stop()
})

it('arms countdown when tracking a run that already completed', async () => {
  vi.useFakeTimers()
  const store = memoryStore(chatRun({ status: 'completed', chatSessionId: null }))
  const closer = new AutomationChatAutoClose(store, {} as never, host({ now: () => 5_000 }))
  closer.start()
  await closer.track('chat-1', 'run-1')
  expect(store.run.chatAutoClose?.closesAt).toBe(5_000 + WORKER_AUTO_CLOSE_GRACE_MS)
  expect(store.run.chatAutoClose?.graceStartedAt).toBe(5_000)
  closer.stop()
})

it('keeps terminal lifecycle and stopped history on unretired close and clears on later replay', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = memoryStore(
    chatRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: null,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const stoppedHistory: AutomationRunTerminalHistory = {
    worktreeId: 'ws-1',
    paneKey: 'tab:pane',
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    operationId: 'op-1',
    state: 'stopped'
  }
  let nowMs = 5_000
  let closeCalls = 0
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => nowMs,
      enableTerminalAutoClose: true,
      observeRunTerminal: () => ({ work: { state: 'idle' } }),
      closeRunTerminal: async () => {
        closeCalls += 1
        if (closeCalls === 1) {
          store.run = { ...store.run, terminalHistory: stoppedHistory }
          return { closed: true, history: stoppedHistory, stopped: true, retired: false }
        }
        store.run = {
          ...store.run,
          terminalHistory: { ...stoppedHistory, state: 'retired' }
        }
        return {
          closed: true,
          history: { ...stoppedHistory, state: 'retired' },
          stopped: true,
          retired: true
        }
      }
    })
  )
  closer.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.run.terminalAutoClose?.closesAt).toBe(5_000 + WORKER_AUTO_CLOSE_GRACE_MS)

  nowMs += WORKER_AUTO_CLOSE_GRACE_MS
  await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS)
  expect(closeCalls).toBe(1)
  expect(store.run.terminalAutoClose).toBeDefined()
  expect(store.run.terminalAutoClose?.paneKey).toBe('tab:pane')
  expect(store.run.terminalHistory?.state).toBe('stopped')

  nowMs += 15_000
  await vi.advanceTimersByTimeAsync(15_000)
  expect(closeCalls).toBe(2)
  expect(store.run.terminalAutoClose).toBeUndefined()
  expect(store.run.terminalHistory?.state).toBe('retired')
  closer.stop()
})

it('hides an unkept run terminal while close is disabled and recovers Keep in memory only', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = memoryStore(
    chatRun({
      status: 'completed',
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: null,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(store, {} as never, host())
  closer.start()
  await vi.advanceTimersByTimeAsync(0)

  expect(closer.readTerminal('tab:pane')).toBeNull()
  expect(closer.readTerminal('tab:manual')).toBeNull()
  await expect(closer.setTerminalKeptOpenByPane('tab:manual', true)).resolves.toBeNull()
  expect(store.run.terminalAutoClose?.kept).toBe(false)

  await expect(closer.setTerminalKeptOpenByPane('tab:pane', true)).resolves.toEqual({
    kept: true,
    automation: true
  })
  // In-memory snapshot re-instantiation only; real disk reload/process restart is UNRUN/open.
  const snapshot = structuredClone(store.run)
  closer.stop()

  const restartedStore = memoryStore(snapshot)
  const restarted = new AutomationChatAutoClose(restartedStore, {} as never, host())
  restarted.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(restarted.readTerminal('tab:pane')).toEqual({ kept: true, automation: true })

  await expect(restarted.setTerminalKeptOpenByPane('tab:pane', false)).resolves.toBeNull()
  expect(restartedStore.run.terminalAutoClose?.kept).toBe(false)
  restarted.stop()
})

it('never schedules or fires a run terminal close timer while close is disabled', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stoppedHistory: AutomationRunTerminalHistory = {
    worktreeId: 'ws-1',
    paneKey: 'tab:pane',
    agent: 'claude',
    providerSession: { key: 'session_id' as const, id: 'sess-1' },
    operationId: 'op-1',
    state: 'retired'
  }
  let nowMs = 10_000
  let closeCalls = 0
  const store = memoryStore(
    chatRun({
      status: 'completed',
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: 'inc-1',
        workspaceId: 'ws-1',
        closesAt: 130_000,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({
      now: () => nowMs,
      observeRunTerminal: () => ({ work: { state: 'idle' } }),
      closeRunTerminal: async () => {
        closeCalls += 1
        return { closed: true, history: stoppedHistory, stopped: true, retired: true }
      }
    })
  )
  closer.start()
  await vi.advanceTimersByTimeAsync(0)
  await closer.setTerminalKeptOpen('run-1', false)
  nowMs += 120_000
  await vi.advanceTimersByTimeAsync(120_000)
  await Promise.resolve()

  expect(closeCalls).toBe(0)
  expect(store.run.terminalAutoClose).toMatchObject({ kept: false, closesAt: 130_000 })
  closer.stop()
})

it('refuses unincarnated run terminal Keep even when close is enabled in a test fixture', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = memoryStore(
    chatRun({
      status: 'dispatched',
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'tab:pane',
      terminalPtyId: 'pty',
      terminalAutoClose: {
        paneKey: 'tab:pane',
        ptyId: 'pty',
        incarnationId: null,
        workspaceId: 'ws-1',
        closesAt: null,
        kept: false,
        activityGeneration: 0
      }
    })
  )
  const closer = new AutomationChatAutoClose(
    store,
    {} as never,
    host({ enableTerminalAutoClose: true, observeRunTerminal: () => ({ work: { state: 'idle' } }) })
  )
  closer.start()
  await vi.advanceTimersByTimeAsync(0)

  expect(closer.readTerminal('tab:pane')).toBeNull()
  await expect(closer.setTerminalKeptOpenByPane('tab:pane', true)).resolves.toBeNull()
  expect(store.run.terminalAutoClose?.kept).toBe(false)
  closer.stop()
})
