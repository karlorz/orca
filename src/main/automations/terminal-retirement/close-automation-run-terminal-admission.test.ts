import { expect, it } from 'vitest'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { AutomationRunTerminalHistory } from '../../../shared/automations/history/automation-run'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { closeAutomationRunTerminal } from './close-automation-run-terminal'
import type {
  CloseAutomationRunTerminalHost,
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './close-automation-run-terminal'
import { isAutomationRunTerminalClosing } from './automation-run-terminal-closing'
import {
  incarnationBoundStopProof,
  localAutomationRunRecoveryOriginAllowed
} from './automation-run-terminal-recovery'
import { createAutomationRunTerminalHost } from '../../runtime/session-tabs/terminal-retirement/automation-run-terminal-runtime-host'
import type { AutomationRunTerminalRuntimeBindings } from '../../runtime/session-tabs/terminal-retirement/automation-run-terminal-runtime-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

const LEAF_ID = '11111111-2222-4333-8444-555555555555'
const PANE_KEY = makePaneKey('tab-1', LEAF_ID)
const expected = { paneKey: PANE_KEY, workspaceId: 'ws-1', ptyId: 'pty-1', incarnationId: 'inc-1' }

function lifecycle(
  overrides: Partial<NonNullable<CloseAutomationRunTerminalInput['run']['terminalAutoClose']>> = {}
) {
  return {
    paneKey: PANE_KEY,
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    workspaceId: 'ws-1',
    closesAt: 1 as number | null,
    kept: false,
    activityGeneration: 0,
    ...overrides
  }
}

function baseRun(): CloseAutomationRunTerminalInput['run'] {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    status: 'completed',
    workspaceId: 'ws-1',
    outputSnapshot: { format: 'plain_text', content: 'done', capturedAt: 9, truncated: false },
    terminalAutoClose: lifecycle()
  }
}

function historyFor(
  overrides: Partial<AutomationRunTerminalHistory> = {}
): AutomationRunTerminalHistory {
  return {
    worktreeId: 'ws-1',
    paneKey: PANE_KEY,
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    launchConfig: { agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm' } },
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    executionHostId: 'local',
    connectionId: null,
    accountId: 'acct-1',
    operationId: 'op-1',
    state: 'archived',
    ...overrides
  }
}

function doneRow(): AgentStatusIpcPayload {
  return {
    state: 'done',
    prompt: '',
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 1,
    paneKey: PANE_KEY,
    runId: 'run-1',
    providerSessionOnly: false,
    agentType: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    launchConfig: { agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm' } },
    backgroundCommands: [],
    subagents: []
  }
}

function closedReason(result: CloseAutomationRunTerminalResult): string | undefined {
  return result.closed ? undefined : result.reason
}

function unitHost(
  rows: Map<string, CloseAutomationRunTerminalInput['run']>,
  overrides: Partial<CloseAutomationRunTerminalHost> = {}
): CloseAutomationRunTerminalHost {
  return {
    getTerminalHandleForPaneKey: () => 'term-1',
    getTerminalPtyIdForHandle: () => 'pty-1',
    getAgentStatusRowsForPane: () => [doneRow()],
    getLivePtyForHandle: () => ({
      pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' }
    }),
    hasHeldInput: () => false,
    subprocessState: () => 'none',
    readExecutionHostId: () => 'local',
    canRecoverHistory: (origin) => localAutomationRunRecoveryOriginAllowed(origin),
    readRecoveryAccount: () => ({ accountId: 'acct-1' }),
    stopAndWait: async (_ptyId, opts) => opts.admit(),
    retireExitedSurface: async (_expected, admit) => (admit ? admit() : false),
    readTypedInputRevision: () => 0,
    readCurrentRun: (id) => rows.get(id) ?? null,
    readStopProof: () => 'exited',
    ...overrides
  }
}

it('zero stop when original host changes during deferred provider-startup admit await', async () => {
  const rows = new Map([[baseRun().id, baseRun()]])
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let hostId = 'local'
  let killed = 0
  const persisted: string[] = []
  const pending = closeAutomationRunTerminal(
    unitHost(rows, {
      readExecutionHostId: () => hostId,
      stopAndWait: async (_ptyId, opts) => {
        started.resolve()
        await gate.promise
        if (!opts.admit()) {
          return false
        }
        killed += 1
        return true
      }
    }),
    {
      expected,
      run: baseRun(),
      wanted: () => true,
      persistHistory: async (h) => {
        persisted.push(h.state)
        return true
      }
    }
  )
  await started.promise
  hostId = 'ssh:remote-2'
  gate.resolve()
  const result = await pending
  expect(closedReason(result)).toBe('stop-refused')
  expect(killed).toBe(0)
  expect(persisted).toEqual(['archived'])
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
})

it('zero stop when recovery account changes or becomes unproven during provider-startup await', async () => {
  const nextAccounts: Array<{ accountId: string | null } | null> = [{ accountId: 'acct-2' }, null]
  for (const nextAccount of nextAccounts) {
    const rows = new Map([[baseRun().id, baseRun()]])
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let account: { accountId: string | null } | null = { accountId: 'acct-1' }
    let killed = 0
    const pending = closeAutomationRunTerminal(
      unitHost(rows, {
        readRecoveryAccount: () => account,
        stopAndWait: async (_ptyId, opts) => {
          started.resolve()
          await gate.promise
          if (!opts.admit()) {
            return false
          }
          killed += 1
          return true
        }
      }),
      {
        expected,
        run: baseRun(),
        wanted: () => true,
        persistHistory: async () => true
      }
    )
    await started.promise
    account = nextAccount
    gate.resolve()
    const result = await pending
    expect(closedReason(result)).toBe('stop-refused')
    expect(killed).toBe(0)
    expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
  }
})

it('zero retirement when deferred-save replay Store row is replaced (Keep, operation, identity, lifecycle)', async () => {
  type CloseRow = CloseAutomationRunTerminalInput['run']
  const mutations: Array<(row: CloseRow) => CloseRow> = [
    (row) => ({ ...row, terminalAutoClose: lifecycle({ kept: true, closesAt: null }) }),
    (row) => ({
      ...row,
      terminalHistory: { ...row.terminalHistory!, operationId: 'op-replaced' }
    }),
    (row) => ({
      ...row,
      terminalHistory: { ...row.terminalHistory!, ptyId: 'pty-replaced' }
    }),
    (row) => ({
      ...row,
      terminalHistory: { ...row.terminalHistory!, incarnationId: 'inc-2' }
    }),
    (row) => ({
      ...row,
      terminalHistory: { ...row.terminalHistory!, worktreeId: 'ws-other' }
    }),
    (row) => ({ ...row, terminalAutoClose: lifecycle({ closesAt: 99 }) }),
    (row) => ({ ...row, status: 'dispatching' })
  ]
  for (const mutate of mutations) {
    const initial: CloseAutomationRunTerminalInput['run'] = {
      ...baseRun(),
      terminalHistory: historyFor()
    }
    const rows = new Map([[initial.id, initial]])
    const gate = Promise.withResolvers<void>()
    const saving = Promise.withResolvers<void>()
    const persisted: string[] = []
    let retireCalls = 0
    const pending = closeAutomationRunTerminal(
      unitHost(rows, {
        getLivePtyForHandle: () => null,
        retireExitedSurface: async (_expected, admit) => {
          retireCalls += 1
          return admit ? admit() : false
        }
      }),
      {
        expected,
        run: initial,
        wanted: () => true,
        persistHistory: async (h) => {
          persisted.push(h.state)
          const current = rows.get(initial.id) ?? initial
          rows.set(initial.id, { ...current, terminalHistory: h })
          if (h.state === 'stopped') {
            saving.resolve()
            await gate.promise
            rows.set(initial.id, mutate(rows.get(initial.id) ?? current))
          }
          return true
        }
      }
    )
    await saving.promise
    gate.resolve()
    const result = await pending
    expect(closedReason(result)).toBe('replay-unproven')
    expect(retireCalls).toBe(0)
    expect(persisted).toEqual(['stopped'])
    expect(rows.get(initial.id)?.terminalHistory?.state).not.toBe('retired')
  }
})

type FakeLayoutState = {
  commits: number
  stoppedPty: boolean
  beforeLayoutAdmit?: () => void
  layoutQueue?: { started: () => void; gate: Promise<void> }
  verdict: { status: string; incarnationId?: string } | null
  liveIncarnation: string | null
}

function runtimeBindings(
  rows: Map<string, CloseAutomationRunTerminalInput['run']>,
  state: FakeLayoutState
): AutomationRunTerminalRuntimeBindings {
  const fakeStore = {
    applyLayoutCommand: async (
      command: { expectedPtyId?: string; expectedIncarnationId?: string },
      _holders: unknown,
      run?: { admit?: (partitions?: unknown) => boolean; durable?: boolean }
    ) => {
      expect(run?.durable).toBe(true)
      expect(command.expectedPtyId).toBe('pty-1')
      expect(command.expectedIncarnationId).toBe('inc-1')
      const q = state.layoutQueue
      if (q) {
        q.started()
        await q.gate
      }
      state.beforeLayoutAdmit?.()
      const admitted = run?.admit ? run.admit() : false
      if (!admitted) {
        return { ok: false, code: 'tab_not_found' }
      }
      state.commits += 1
      return { ok: true, result: {} }
    },
    listAutomationRuns: (automationId?: string) =>
      Array.from(rows.values()).filter((r) => !automationId || r.automationId === automationId),
    getWorktreeMeta: () => ({ hostId: 'local' }),
    getWorkspaceSession: () => ({
      terminalLayoutsByTabId: { 'tab-1': { root: null } }
    })
  }
  return {
    getTerminalHandleForPaneKey: () => 'term-1',
    getTerminalPtyIdForHandle: () => 'pty-1',
    getAgentStatusRowsForPane: () => [doneRow()],
    getLivePtyForHandle: () => {
      if (state.stoppedPty) {
        return null
      }
      return { pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' } }
    },
    pendingHeldInputWriteByPty: new Map(),
    paneKeyForPtyId: () => PANE_KEY,
    ptyController: {
      stopAndWait: async (_ptyId, opts) => {
        if (!opts.admit()) {
          return false
        }
        state.stoppedPty = true
        state.liveIncarnation = null
        return true
      }
    },
    getPtyLivenessVerdict: () => state.verdict,
    getLivePtyIncarnationForPtyId: () => state.liveIncarnation,
    getWorkspaceSessionHostIdsForTab: () => ['local'],
    store: fakeStore as unknown as RuntimeStore
  }
}

it('real runtime layout admit vetoes replay and normal retirement on row replacement', async () => {
  for (const mode of ['replay', 'normal'] as const) {
    for (const replace of ['keep', 'operation'] as const) {
      const initial: CloseAutomationRunTerminalInput['run'] =
        mode === 'replay'
          ? { ...baseRun(), terminalHistory: historyFor() }
          : baseRun()
      const rows = new Map([[initial.id, initial]])
      const state: FakeLayoutState = {
        commits: 0,
        stoppedPty: mode === 'replay',
        verdict: { status: 'exited', incarnationId: 'inc-1' },
        liveIncarnation: mode === 'replay' ? null : 'inc-1'
      }
      state.beforeLayoutAdmit = () => {
        const row = rows.get(initial.id) ?? initial
        if (replace === 'keep') {
          rows.set(row.id, { ...row, terminalAutoClose: lifecycle({ kept: true, closesAt: null }) })
        } else if (row.terminalHistory) {
          rows.set(row.id, {
            ...row,
            terminalHistory: { ...row.terminalHistory, operationId: 'op-replaced-at-layout' }
          })
        }
      }
      const runtimeHost = {
        ...createAutomationRunTerminalHost(runtimeBindings(rows, state)),
        readRecoveryAccount: () => ({ accountId: 'acct-1' })
      }
      const persisted: string[] = []
      const result = await closeAutomationRunTerminal(runtimeHost, {
        expected,
        run: initial,
        wanted: () => rows.get(initial.id)?.terminalAutoClose?.kept !== true,
        persistHistory: async (h) => {
          persisted.push(h.state)
          const current = rows.get(initial.id) ?? initial
          rows.set(initial.id, { ...current, terminalHistory: h })
          return true
        }
      })
      expect(result.closed).toBe(false)
      expect(state.commits).toBe(0)
      expect(persisted).not.toContain('retired')
      expect(rows.get(initial.id)?.terminalHistory?.state).not.toBe('retired')
    }
  }
})

it('real runtime layout admit retires positive replay once when admission holds at commit', async () => {
  const initial: CloseAutomationRunTerminalInput['run'] = {
    ...baseRun(),
    terminalHistory: historyFor()
  }
  const rows = new Map([[initial.id, initial]])
  const state: FakeLayoutState = {
    commits: 0,
    stoppedPty: true,
    verdict: { status: 'exited', incarnationId: 'inc-1' },
    liveIncarnation: null
  }
  const runtimeHost = {
    ...createAutomationRunTerminalHost(runtimeBindings(rows, state)),
    readRecoveryAccount: () => ({ accountId: 'acct-1' })
  }
  const persisted: string[] = []
  const result = await closeAutomationRunTerminal(runtimeHost, {
    expected,
    run: initial,
    wanted: () => true,
    persistHistory: async (h) => {
      persisted.push(h.state)
      const current = rows.get(initial.id) ?? initial
      rows.set(initial.id, { ...current, terminalHistory: h })
      return true
    }
  })
  expect(result).toMatchObject({ closed: true, stopped: true, retired: true })
  expect(state.commits).toBe(1)
  expect(persisted).toEqual(['stopped', 'retired'])
})

it('incarnationBoundStopProof refuses unknown or replacement incarnations and PTY-key-only proof', () => {
  expect(
    incarnationBoundStopProof({ status: 'exited', incarnationId: 'inc-1' }, null, 'inc-1')
  ).toBe('exited')
  expect(incarnationBoundStopProof({ status: 'exited' }, null, 'inc-1')).toBe('unverifiable')
  expect(
    incarnationBoundStopProof({ status: 'exited', incarnationId: 'inc-2' }, null, 'inc-1')
  ).toBe('unverifiable')
  expect(
    incarnationBoundStopProof({ status: 'exited', incarnationId: 'inc-1' }, 'inc-2', 'inc-1')
  ).toBe('live')
  expect(
    incarnationBoundStopProof({ status: 'exited', incarnationId: 'inc-1' }, 'inc-1', 'inc-1')
  ).toBe('live')
  expect(
    incarnationBoundStopProof({ status: 'exited', incarnationId: 'inc-1' }, null, null)
  ).toBe('unverifiable')
  expect(incarnationBoundStopProof(null, null, 'inc-1')).toBe('missing')
  expect(incarnationBoundStopProof({ status: 'live' }, null, 'inc-1')).toBe('live')
})

it('missing-observation replay refuses PTY-key-only exit verdict or live replacement incarnation', async () => {
  for (const variant of ['unbound-verdict', 'replacement-live'] as const) {
    const initial: CloseAutomationRunTerminalInput['run'] = {
      ...baseRun(),
      terminalHistory: historyFor()
    }
    const rows = new Map([[initial.id, initial]])
    const state: FakeLayoutState = {
      commits: 0,
      stoppedPty: true,
      verdict:
        variant === 'unbound-verdict'
          ? { status: 'exited' }
          : { status: 'exited', incarnationId: 'inc-1' },
      liveIncarnation: null
    }
    if (variant === 'replacement-live') {
      state.liveIncarnation = 'inc-2'
    }
    const runtimeHost = createAutomationRunTerminalHost(runtimeBindings(rows, state))
    let persistCalls = 0
    const result = await closeAutomationRunTerminal(runtimeHost, {
      expected,
      run: initial,
      wanted: () => true,
      persistHistory: async () => {
        persistCalls += 1
        return true
      }
    })
    expect(closedReason(result)).toBe('replay-unproven')
    expect(persistCalls).toBe(0)
    expect(state.commits).toBe(0)
  }
})

it('normal close binds readStopProof to expected incarnation (wrong incarnation refuses)', async () => {
  for (const verdictInc of ['inc-1', 'inc-other']) {
    const rows = new Map<string, CloseAutomationRunTerminalInput['run']>([
      [baseRun().id, baseRun()]
    ])
    const seen: Array<string | undefined> = []
    const persisted: string[] = []
    const result = await closeAutomationRunTerminal(
      unitHost(rows, {
        readStopProof: (_ptyId, inc) => {
          seen.push(inc)
          return inc === 'inc-1' && verdictInc === 'inc-1' ? 'exited' : 'unverifiable'
        },
        retireExitedSurface: async (_expected, admit) => (admit ? admit() : false)
      }),
      {
        expected,
        run: baseRun(),
        wanted: () => true,
        persistHistory: async (h) => {
          persisted.push(h.state)
          const current = rows.get(baseRun().id) ?? baseRun()
          rows.set(baseRun().id, { ...current, terminalHistory: h })
          return true
        }
      }
    )
    if (verdictInc === 'inc-1') {
      expect(result.closed).toBe(true)
      expect(seen.length).toBeGreaterThan(1)
      expect(seen.every((inc) => inc === 'inc-1')).toBe(true)
    } else {
      expect(seen).toEqual(['inc-1'])
      expect(closedReason(result)).toBe('stop-unverifiable')
      expect(persisted).toEqual(['archived'])
    }
    expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
  }
})

it('layout writer admission vetoes queued retirement when row or stop proof changes before dequeue', async () => {
  for (const variant of [
    'replay-keep',
    'replay-operation',
    'normal-keep',
    'normal-operation',
    'normal-wanted',
    'normal-stop-proof'
  ] as const) {
    const mode = variant.startsWith('replay') ? 'replay' : 'normal'
    const initial: CloseAutomationRunTerminalInput['run'] =
      mode === 'replay' ? { ...baseRun(), terminalHistory: historyFor() } : baseRun()
    const rows = new Map<string, CloseAutomationRunTerminalInput['run']>([[initial.id, initial]])
    const queued = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const state: FakeLayoutState = {
      commits: 0,
      stoppedPty: mode === 'replay',
      verdict: { status: 'exited', incarnationId: 'inc-1' },
      liveIncarnation: mode === 'replay' ? null : 'inc-1',
      layoutQueue: { started: () => queued.resolve(), gate: gate.promise }
    }
    const runtimeHost = {
      ...createAutomationRunTerminalHost(runtimeBindings(rows, state)),
      readRecoveryAccount: () => ({ accountId: 'acct-1' })
    }
    let wantedValue = true
    const persisted: string[] = []
    const pending = closeAutomationRunTerminal(runtimeHost, {
      expected,
      run: initial,
      wanted: () => wantedValue,
      persistHistory: async (h) => {
        persisted.push(h.state)
        const current = rows.get(initial.id) ?? initial
        rows.set(initial.id, { ...current, terminalHistory: h })
        return true
      }
    })
    await queued.promise
    const row = rows.get(initial.id) ?? initial
    if (variant === 'replay-keep' || variant === 'normal-keep') {
      rows.set(row.id, { ...row, terminalAutoClose: lifecycle({ kept: true, closesAt: null }) })
    } else if (variant === 'replay-operation' || variant === 'normal-operation') {
      rows.set(row.id, {
        ...row,
        terminalHistory: { ...row.terminalHistory!, operationId: 'op-replaced-while-queued' }
      })
    } else if (variant === 'normal-wanted') {
      wantedValue = false
    } else if (variant === 'normal-stop-proof') {
      state.liveIncarnation = 'inc-replacement'
    }
    gate.resolve()
    const result = await pending
    expect(result.closed).toBe(false)
    expect(closedReason(result)).toBe(
      mode === 'replay' ? 'replay-unproven' : 'changed-before-retire'
    )
    expect(state.commits).toBe(0)
    expect(persisted).not.toContain('retired')
    expect(rows.get(initial.id)?.terminalHistory?.state).not.toBe('retired')
    expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
  }
})
