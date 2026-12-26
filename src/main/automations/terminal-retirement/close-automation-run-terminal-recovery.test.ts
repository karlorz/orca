import { expect, it } from 'vitest'
import { closeAutomationRunTerminal } from './close-automation-run-terminal'
import { localAutomationRunRecoveryOriginAllowed } from './automation-run-terminal-recovery'
import type { AutomationRunTerminalHistory } from '../../../shared/automations/history/automation-run'
import type {
  CloseAutomationRunTerminalHost,
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './close-automation-run-terminal'
import type { AutomationRunTerminalObservationHost } from './automation-run-terminal-observation'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isAutomationRunTerminalClosing } from './automation-run-terminal-closing'

function statusRow(
  row: Partial<AgentStatusIpcPayload> & Pick<AgentStatusIpcPayload, 'state'>
): AgentStatusIpcPayload {
  return {
    prompt: '',
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 1,
    paneKey: 'tab:leaf',
    backgroundCommands: [],
    subagents: [],
    ...row
  }
}

function closedReason(result: CloseAutomationRunTerminalResult): string | undefined {
  return result.closed ? undefined : result.reason
}

const expected = {
  paneKey: 'tab:leaf',
  workspaceId: 'ws-1',
  ptyId: 'pty-1',
  incarnationId: 'inc-1'
}

const run: CloseAutomationRunTerminalInput['run'] = {
  id: 'run-1',
  automationId: 'auto-1',
  status: 'completed' as const,
  workspaceId: 'ws-1',
  outputSnapshot: {
    format: 'plain_text' as const,
    content: 'done',
    capturedAt: 9,
    truncated: false
  },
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

function host(
  overrides: Partial<CloseAutomationRunTerminalHost> = {}
): CloseAutomationRunTerminalHost {
  const observation: AutomationRunTerminalObservationHost = {
    getTerminalHandleForPaneKey: () => 'term_1',
    getTerminalPtyIdForHandle: () => 'pty-1',
    getAgentStatusRowsForPane: () => [
      statusRow({
        state: 'done',
        providerSessionOnly: false,
        paneKey: 'tab:leaf',
        runId: 'run-1',
        agentType: 'claude',
        providerSession: { key: 'session_id', id: 'sess-1' },
        launchConfig: {
          agentArgs: '--model claude-sonnet-4',
          agentEnv: { TERM: 'xterm' }
        }
      })
    ],
    getLivePtyForHandle: () => ({
      pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' }
    }),
    hasHeldInput: () => false,
    subprocessState: () => 'none',
    readExecutionHostId: () => 'local'
  }
  const rows = new Map([[run.id, run]])
  return {
    ...observation,
    canRecoverHistory: (origin) => localAutomationRunRecoveryOriginAllowed(origin),
    readRecoveryAccount: () => ({ accountId: 'acct-1' }),
    stopAndWait: async (_ptyId, opts) => {
      expect(opts.keepHistory).toBe(true)
      expect(opts.expectedIncarnationId).toBe('inc-1')
      expect(opts.admit()).toBe(true)
      return true
    },
    retireExitedSurface: async () => true,
    readTypedInputRevision: () => 0,
    readCurrentRun: (runId) => rows.get(runId) ?? null,
    readStopProof: () => 'exited',
    ...overrides
  }
}

function archivedHistory(
  overrides: Partial<AutomationRunTerminalHistory> = {}
): AutomationRunTerminalHistory {
  return {
    worktreeId: 'ws-1',
    paneKey: 'tab:leaf',
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    executionHostId: 'local',
    connectionId: null,
    accountId: 'acct-1',
    operationId: 'op-replay',
    state: 'archived',
    ...overrides
  }
}

it('replays archived retirement only with affirmative exit proof and matching identity', async () => {
  const archivedRun: CloseAutomationRunTerminalInput['run'] = {
    ...run,
    terminalHistory: archivedHistory()
  }
  let stopped = false
  const persisted: string[] = []
  const result = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: () => null,
      readCurrentRun: () => archivedRun,
      readStopProof: () => 'exited',
      stopAndWait: async () => {
        stopped = true
        return true
      }
    }),
    {
      expected,
      run: archivedRun,
      wanted: () => true,
      persistHistory: async (history) => {
        persisted.push(history.state)
        return true
      }
    }
  )
  expect(stopped).toBe(false)
  expect(persisted).toEqual(['stopped', 'retired'])
  expect(result.closed).toBe(true)
  if (result.closed) {
    expect(result.history.state).toBe('retired')
    expect(result.stopped).toBe(true)
    expect(result.retired).toBe(true)
  }
})

it('refuses crash replay when exit proof is missing or Keep is set after archive', async () => {
  const base: CloseAutomationRunTerminalInput['run'] = {
    ...run,
    terminalHistory: archivedHistory()
  }
  for (const readStopProof of [
    () => 'live' as const,
    () => 'unverifiable' as const,
    () => 'missing' as const
  ]) {
    let retiredCalled = false
    let persistCalls = 0
    const result = await closeAutomationRunTerminal(
      host({
        getLivePtyForHandle: () => null,
        readCurrentRun: () => base,
        readStopProof,
        retireExitedSurface: async () => {
          retiredCalled = true
          return true
        }
      }),
      {
        expected,
        run: base,
        wanted: () => true,
        persistHistory: async () => {
          persistCalls += 1
          return true
        }
      }
    )
    expect(result.closed).toBe(false)
    expect(retiredCalled).toBe(false)
    expect(persistCalls).toBe(0)
  }
  const keptRun: CloseAutomationRunTerminalInput['run'] = {
    ...base,
    terminalAutoClose: {
      paneKey: 'tab:leaf',
      ptyId: 'pty-1',
      incarnationId: 'inc-1',
      workspaceId: 'ws-1',
      closesAt: 9,
      kept: true,
      activityGeneration: 1
    }
  }
  let keptRetireCalls = 0
  let keptPersistCalls = 0
  const kept = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: () => null,
      readCurrentRun: () => keptRun,
      readStopProof: () => 'exited',
      retireExitedSurface: async () => {
        keptRetireCalls += 1
        return true
      }
    }),
    {
      expected,
      run: keptRun,
      wanted: () => true,
      persistHistory: async () => {
        keptPersistCalls += 1
        return true
      }
    }
  )
  expect(kept.closed).toBe(false)
  expect(keptRetireCalls).toBe(0)
  expect(keptPersistCalls).toBe(0)
})

it('refuses non-local execution host before archive', async () => {
  let persisted = false
  const result = await closeAutomationRunTerminal(
    host({
      readExecutionHostId: () => 'remote-1'
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => {
        persisted = true
        return true
      }
    }
  )
  expect(result.closed).toBe(false)
  expect(persisted).toBe(false)
})

it('refuses unproven or unsupported host, connection, or account with zero persist and zero stop', async () => {
  for (const overrides of [
    { canRecoverHistory: () => false },
    { readRecoveryAccount: () => null },
    { readExecutionHostId: () => 'ssh:remote-9' },
    {
      getAgentStatusRowsForPane: () => [
        statusRow({
          state: 'done',
          providerSessionOnly: false,
          paneKey: 'tab:leaf',
          runId: 'run-1',
          agentType: 'claude',
          connectionId: 'ssh-conn-9',
          providerSession: { key: 'session_id', id: 'sess-1' },
          launchConfig: { agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm' } }
        })
      ]
    }
  ] satisfies Partial<CloseAutomationRunTerminalHost>[]) {
    let persistCalls = 0
    let stopCalls = 0
    const result = await closeAutomationRunTerminal(
      host({
        ...overrides,
        stopAndWait: async () => {
          stopCalls += 1
          return true
        }
      }),
      {
        expected,
        run,
        wanted: () => true,
        persistHistory: async () => {
          persistCalls += 1
          return true
        }
      }
    )
    expect(closedReason(result)).toBe('history-unproven')
    expect(persistCalls).toBe(0)
    expect(stopCalls).toBe(0)
  }
})

it('refuses stop when original host or account changes before or after archive persist', async () => {
  let earlyPersist = 0
  let earlyStop = 0
  const early = await closeAutomationRunTerminal(
    host({
      readExecutionHostId: () => 'runtime:remote-env',
      stopAndWait: async () => {
        earlyStop += 1
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => {
        earlyPersist += 1
        return true
      }
    }
  )
  expect(early.closed).toBe(false)
  expect(earlyPersist).toBe(0)
  expect(earlyStop).toBe(0)

  const hostState = { hostId: 'local' }
  let hostChangeStop = 0
  let hostChangeRetire = 0
  const hostAfter = await closeAutomationRunTerminal(
    host({
      readExecutionHostId: () => hostState.hostId,
      stopAndWait: async (_ptyId, opts) => {
        if (opts.admit()) {
          hostChangeStop += 1
        }
        return false
      },
      retireExitedSurface: async () => {
        hostChangeRetire += 1
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => {
        hostState.hostId = 'ssh:remote-2'
        return true
      }
    }
  )
  expect(closedReason(hostAfter)).toBe('changed-after-persist')
  expect(hostChangeStop).toBe(0)
  expect(hostChangeRetire).toBe(0)

  for (const change of [
    (state: { account: { accountId: string | null } | null }) => {
      state.account = { accountId: 'acct-2' }
    },
    (state: { account: { accountId: string | null } | null }) => {
      state.account = null
    }
  ]) {
    const state: { account: { accountId: string | null } | null } = {
      account: { accountId: 'acct-1' }
    }
    let stopCalls = 0
    let retireCalls = 0
    const result = await closeAutomationRunTerminal(
      host({
        readRecoveryAccount: () => state.account,
        stopAndWait: async (_ptyId, opts) => {
          if (opts.admit()) {
            stopCalls += 1
          }
          return false
        },
        retireExitedSurface: async () => {
          retireCalls += 1
          return true
        }
      }),
      {
        expected,
        run,
        wanted: () => true,
        persistHistory: async () => {
          change(state)
          return true
        }
      }
    )
    expect(closedReason(result)).toBe('changed-after-persist')
    expect(stopCalls).toBe(0)
    expect(retireCalls).toBe(0)
  }
})

it('refuses stop admission when account changes inside stopAndWait before admit', async () => {
  const state: { account: { accountId: string | null } | null } = {
    account: { accountId: 'acct-1' }
  }
  let admitted = true
  let retireCalls = 0
  const result = await closeAutomationRunTerminal(
    host({
      readRecoveryAccount: () => state.account,
      stopAndWait: async (_ptyId, opts) => {
        state.account = { accountId: 'acct-3' }
        admitted = opts.admit()
        return false
      },
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    { expected, run, wanted: () => true, persistHistory: async () => true }
  )
  expect(admitted).toBe(false)
  expect(closedReason(result)).toBe('stop-refused')
  expect(retireCalls).toBe(0)
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
})

async function runMissingObservationCase(options: {
  history?: Partial<AutomationRunTerminalHistory>
  omitHistory?: boolean
  lifecycle?: Partial<NonNullable<CloseAutomationRunTerminalInput['run']['terminalAutoClose']>>
  callerGeneration?: number
  proof?: 'exited' | 'live' | 'unverifiable' | 'missing'
  wanted?: boolean
  canRecoverHistory?: CloseAutomationRunTerminalHost['canRecoverHistory']
}): Promise<{
  result: CloseAutomationRunTerminalResult
  persistCalls: number
  retireCalls: number
  stopCalls: number
}> {
  const lifecycle: NonNullable<CloseAutomationRunTerminalInput['run']['terminalAutoClose']> = {
    paneKey: 'tab:leaf',
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    workspaceId: 'ws-1',
    closesAt: 1,
    kept: false,
    activityGeneration: 0,
    ...options.lifecycle
  }
  const terminalHistory = options.omitHistory ? undefined : archivedHistory(options.history ?? {})
  const currentRun: CloseAutomationRunTerminalInput['run'] = {
    ...run,
    terminalAutoClose: lifecycle,
    terminalHistory
  }
  const callerRun: CloseAutomationRunTerminalInput['run'] =
    options.callerGeneration !== undefined
      ? {
          ...currentRun,
          terminalAutoClose: { ...lifecycle, activityGeneration: options.callerGeneration }
        }
      : currentRun
  let persistCalls = 0
  let retireCalls = 0
  let stopCalls = 0
  const result = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: () => null,
      readCurrentRun: () => currentRun,
      readStopProof: () => options.proof ?? 'exited',
      ...(options.canRecoverHistory ? { canRecoverHistory: options.canRecoverHistory } : {}),
      stopAndWait: async () => {
        stopCalls += 1
        return true
      },
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    {
      expected,
      run: callerRun,
      wanted: () => options.wanted ?? true,
      persistHistory: async () => {
        persistCalls += 1
        return true
      }
    }
  )
  return { result, persistCalls, retireCalls, stopCalls }
}

it('replays missing observation only when identity, Keep/deadline/generation, origin, and exit proof hold', async () => {
  const positive = await runMissingObservationCase({})
  expect(positive.result.closed).toBe(true)
  expect(positive.retireCalls).toBe(1)
  expect(positive.stopCalls).toBe(0)
  expect(positive.persistCalls).toBe(2)

  const refusals = await Promise.all([
    runMissingObservationCase({ history: { ptyId: 'pty-other' } }),
    runMissingObservationCase({ history: { incarnationId: 'inc-other' } }),
    runMissingObservationCase({ history: { operationId: '' } }),
    runMissingObservationCase({ lifecycle: { closesAt: null } }),
    runMissingObservationCase({ lifecycle: { kept: true } }),
    runMissingObservationCase({ callerGeneration: 7 }),
    runMissingObservationCase({ history: { accountId: undefined } }),
    runMissingObservationCase({ history: { executionHostId: 'ssh:remote-1' } }),
    runMissingObservationCase({ proof: 'live' }),
    runMissingObservationCase({ proof: 'unverifiable' }),
    runMissingObservationCase({ proof: 'missing' }),
    runMissingObservationCase({ wanted: false }),
    runMissingObservationCase({ canRecoverHistory: () => false }),
    runMissingObservationCase({ omitHistory: true })
  ])
  for (const item of refusals) {
    expect(item.result.closed).toBe(false)
    expect(item.retireCalls).toBe(0)
    expect(item.persistCalls).toBe(0)
    expect(item.stopCalls).toBe(0)
  }
})

it('recovers stopped history with explicit exited proof and rechecks proof after await', async () => {
  const stoppedRun: CloseAutomationRunTerminalInput['run'] = {
    ...run,
    terminalHistory: archivedHistory({ state: 'stopped' })
  }
  const persisted: string[] = []
  let retireCalls = 0
  const recovered = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: () => null,
      readCurrentRun: () => stoppedRun,
      readStopProof: () => 'exited',
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    {
      expected,
      run: stoppedRun,
      wanted: () => true,
      persistHistory: async (history) => {
        persisted.push(history.state)
        return true
      }
    }
  )
  expect(recovered).toMatchObject({ closed: true, stopped: true, retired: true })
  expect(persisted).toEqual(['retired'])
  expect(retireCalls).toBe(1)

  let proofReads = 0
  let lateRetireCalls = 0
  const lateChange = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: () => null,
      readCurrentRun: () => ({
        ...run,
        terminalHistory: archivedHistory()
      }),
      readStopProof: () => {
        proofReads += 1
        return proofReads === 1 ? 'exited' : 'live'
      },
      retireExitedSurface: async () => {
        lateRetireCalls += 1
        return true
      }
    }),
    {
      expected,
      run: { ...run, terminalHistory: archivedHistory() },
      wanted: () => true,
      persistHistory: async () => true
    }
  )
  expect(closedReason(lateChange)).toBe('replay-unproven')
  expect(lateRetireCalls).toBe(0)
})

it('fails closed after stop when recovery authority is revoked and completes later on exit proof', async () => {
  let allowed = true
  let live = true
  const rows = new Map<string, CloseAutomationRunTerminalInput['run']>([[run.id, run]])
  const persisted: string[] = []
  let retireCalls = 0
  const readLive = () =>
    live ? { pty: { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' } } : null
  const persistHistory = async (history: AutomationRunTerminalHistory) => {
    persisted.push(history.state)
    const current = rows.get(run.id) ?? run
    rows.set(run.id, { ...current, terminalHistory: history })
    return true
  }
  const first = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: readLive,
      readCurrentRun: (id) => rows.get(id) ?? null,
      canRecoverHistory: () => allowed,
      readStopProof: () => 'exited',
      stopAndWait: async (_ptyId, opts) => {
        expect(opts.admit()).toBe(true)
        live = false
        allowed = false
        return true
      },
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    { expected, run, wanted: () => true, persistHistory }
  )
  expect(closedReason(first)).toBe('changed-after-stop')
  expect(persisted).toEqual(['archived'])
  expect(retireCalls).toBe(0)
  expect(rows.get(run.id)?.terminalHistory?.state).toBe('archived')
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)

  allowed = true
  persisted.length = 0
  const currentRun = rows.get(run.id)!
  const second = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: readLive,
      readCurrentRun: (id) => rows.get(id) ?? null,
      canRecoverHistory: () => allowed,
      readStopProof: () => 'exited',
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    {
      expected,
      run: currentRun,
      wanted: () => true,
      persistHistory
    }
  )
  expect(second).toMatchObject({ closed: true, stopped: true, retired: true })
  expect(persisted).toEqual(['stopped', 'retired'])
  expect(retireCalls).toBe(1)
})

it('fails closed after stop and before retire when Keep is set during stopAndWait await', async () => {
  const rows = new Map<string, CloseAutomationRunTerminalInput['run']>([[run.id, run]])
  const persisted: string[] = []
  let retireCalls = 0
  const result = await closeAutomationRunTerminal(
    host({
      readCurrentRun: (id) => rows.get(id) ?? null,
      stopAndWait: async (_ptyId, opts) => {
        expect(opts.admit()).toBe(true)
        const current = rows.get(run.id) ?? run
        const lifecycle = current.terminalAutoClose
        if (lifecycle) {
          rows.set(run.id, {
            ...current,
            terminalAutoClose: { ...lifecycle, kept: true, closesAt: null }
          })
        }
        return true
      },
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => rows.get(run.id)?.terminalAutoClose?.kept !== true,
      persistHistory: async (history) => {
        persisted.push(history.state)
        const current = rows.get(run.id) ?? run
        rows.set(run.id, { ...current, terminalHistory: history })
        return true
      }
    }
  )
  expect(closedReason(result)).toBe('changed-after-stop')
  expect(persisted).toEqual(['archived'])
  expect(retireCalls).toBe(0)
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
})

it('skips retire with archive/stopped history retained when authority is revoked after stopped persist', async () => {
  let allowed = true
  const rows = new Map<string, CloseAutomationRunTerminalInput['run']>([[run.id, run]])
  const persisted: string[] = []
  let retireCalls = 0
  const result = await closeAutomationRunTerminal(
    host({
      readCurrentRun: (id) => rows.get(id) ?? null,
      canRecoverHistory: () => allowed,
      stopAndWait: async (_ptyId, opts) => {
        expect(opts.admit()).toBe(true)
        return true
      },
      retireExitedSurface: async () => {
        retireCalls += 1
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async (history) => {
        persisted.push(history.state)
        const current = rows.get(run.id) ?? run
        rows.set(run.id, { ...current, terminalHistory: history })
        if (history.state === 'stopped') {
          allowed = false
        }
        return true
      }
    }
  )
  expect(closedReason(result)).toBe('changed-before-retire')
  expect(persisted).toEqual(['archived', 'stopped'])
  expect(rows.get(run.id)?.terminalHistory?.state).toBe('stopped')
  expect(retireCalls).toBe(0)
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
})
