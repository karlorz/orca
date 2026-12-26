import { expect, it } from 'vitest'
import { closeAutomationRunTerminal } from './close-automation-run-terminal'
import type {
  CloseAutomationRunTerminalHost,
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './close-automation-run-terminal'
import type { AutomationRunTerminalObservationHost } from './automation-run-terminal-observation'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  acquireAutomationRunTerminalClosing,
  isAutomationRunTerminalClosing,
  keepRefusedByAutomationRunTerminalClosing,
  releaseAutomationRunTerminalClosing
} from './automation-run-terminal-closing'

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
          agentArgs: '--resume sess-1',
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

it('archives history without plaintext credential env before admitted stop and retires after', async () => {
  const order: string[] = []
  const result = await closeAutomationRunTerminal(
    host({
      stopAndWait: async (_ptyId, opts) => {
        order.push('stop')
        expect(opts.keepHistory).toBe(true)
        expect(opts.admit()).toBe(true)
        expect(isAutomationRunTerminalClosing('pty-1')).toBe(true)
        return true
      },
      retireExitedSurface: async () => {
        order.push('retire')
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async (history) => {
        order.push(`persist:${history.state}`)
        expect(history.providerSession.id).toBe('sess-1')
        expect(history.launchConfig).toEqual({
          agentArgs: '--resume sess-1',
          agentEnv: { TERM: 'xterm' }
        })
        expect(history.executionHostId).toBe('local')
        return true
      }
    }
  )
  expect(order).toEqual([
    'persist:archived',
    'stop',
    'persist:stopped',
    'retire',
    'persist:retired'
  ])
  expect(result).toMatchObject({ closed: true, stopped: true, retired: true })
})

it('leaves the terminal open when recipe or host identity is missing', async () => {
  const result = await closeAutomationRunTerminal(
    host({
      getAgentStatusRowsForPane: () => [
        statusRow({
          state: 'done',
          providerSessionOnly: false,
          paneKey: 'tab:leaf',
          runId: 'run-1',
          agentType: 'claude',
          providerSession: { key: 'session_id', id: 'sess-1' }
        })
      ]
    }),
    { expected, run, wanted: () => true, persistHistory: async () => true }
  )
  expect(closedReason(result)).toBe('history-unproven')
})

it('leaves the terminal open when archive persist fails', async () => {
  let stopped = false
  const result = await closeAutomationRunTerminal(
    host({
      stopAndWait: async () => {
        stopped = true
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => false
    }
  )
  expect(stopped).toBe(false)
  expect(result).toEqual({ closed: false, reason: 'persist-failed' })
})

it('leaves the terminal open when work is busy or unknown', async () => {
  const busy = await closeAutomationRunTerminal(
    host({
      getAgentStatusRowsForPane: () => [
        statusRow({
          state: 'working',
          providerSessionOnly: false,
          paneKey: 'tab:leaf',
          runId: 'run-1'
        })
      ]
    }),
    { expected, run, wanted: () => true, persistHistory: async () => true }
  )
  expect(closedReason(busy)).toBe('work-busy')
  const unknown = await closeAutomationRunTerminal(host({ getAgentStatusRowsForPane: () => [] }), {
    expected,
    run,
    wanted: () => true,
    persistHistory: async () => true
  })
  expect(closedReason(unknown)).toBe('work-unknown')
})

it('rechecks wanted after archive and refuses stop', async () => {
  let wanted = true
  let stopped = false
  const result = await closeAutomationRunTerminal(
    host({
      stopAndWait: async () => {
        stopped = true
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => wanted,
      persistHistory: async () => {
        wanted = false
        return true
      }
    }
  )
  expect(stopped).toBe(false)
  expect(closedReason(result)).toBe('changed-after-persist')
})

it('vetoes stop when Keep is set during persist', async () => {
  const rows = new Map<string, CloseAutomationRunTerminalInput['run']>([[run.id, run]])
  let stopped = false
  const result = await closeAutomationRunTerminal(
    host({
      readCurrentRun: (runId) => rows.get(runId) ?? null,
      stopAndWait: async () => {
        stopped = true
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => {
        const lifecycle = run.terminalAutoClose
        if (!lifecycle) {
          return true
        }
        rows.set(run.id, {
          ...run,
          terminalAutoClose: { ...lifecycle, kept: true, closesAt: null }
        })
        return true
      }
    }
  )
  expect(stopped).toBe(false)
  expect(closedReason(result)).toBe('changed-after-persist')
})

it('vetoes stop when typed input arrives during provider-startup admit', async () => {
  let revision = 0
  const result = await closeAutomationRunTerminal(
    host({
      readTypedInputRevision: () => revision,
      stopAndWait: async (_ptyId, opts) => {
        revision = 1
        expect(opts.admit()).toBe(false)
        return false
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => true
    }
  )
  expect(closedReason(result)).toBe('stop-refused')
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(false)
})

it('refuses retirement when stop proof is missing or unknown', async () => {
  let retired = false
  const missing = await closeAutomationRunTerminal(
    host({
      readStopProof: () => 'missing',
      retireExitedSurface: async () => {
        retired = true
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => true
    }
  )
  expect(retired).toBe(false)
  expect(closedReason(missing)).toBe('stop-missing')
  const unknown = await closeAutomationRunTerminal(
    host({
      readStopProof: () => 'unverifiable',
      retireExitedSurface: async () => {
        retired = true
        return true
      }
    }),
    {
      expected,
      run,
      wanted: () => true,
      persistHistory: async () => true
    }
  )
  expect(retired).toBe(false)
  expect(closedReason(unknown)).toBe('stop-unverifiable')
})

it('does not stop a pane already marked retired', async () => {
  const retiredRun = {
    ...run,
    terminalHistory: {
      worktreeId: 'ws-1',
      paneKey: 'tab:leaf',
      agent: 'claude',
      providerSession: { key: 'session_id' as const, id: 'sess-1' },
      operationId: 'op-1',
      state: 'retired' as const
    }
  }
  let stopped = false
  const result = await closeAutomationRunTerminal(
    host({
      readCurrentRun: () => retiredRun,
      stopAndWait: async () => {
        stopped = true
        return true
      }
    }),
    {
      expected,
      run: retiredRun,
      wanted: () => true,
      persistHistory: async () => true
    }
  )
  expect(stopped).toBe(false)
  expect(closedReason(result)).toBe('already-retired')
})

it('keeps archived history when retirement persist fails after stop', async () => {
  const result = await closeAutomationRunTerminal(host(), {
    expected,
    run,
    wanted: () => true,
    persistHistory: async (history) => history.state !== 'retired'
  })
  expect(result.closed).toBe(true)
  if (result.closed) {
    expect(result.history.state).toBe('stopped')
    expect(result.retired).toBe(false)
  }
})

it('acquires an exclusive incarnation-scoped closing claim and compare-releases it', () => {
  const claim = { ptyId: 'pty-x', incarnationId: 'inc-1', operationId: 'op-1' }
  const other = { ptyId: 'pty-x', incarnationId: 'inc-1', operationId: 'op-2' }
  const token = acquireAutomationRunTerminalClosing(claim)
  expect(token).toMatchObject(claim)
  expect(acquireAutomationRunTerminalClosing(other)).toBeNull()
  expect(releaseAutomationRunTerminalClosing({ ...other, ownerId: 'other-owner' })).toBe(false)
  expect(isAutomationRunTerminalClosing('pty-x')).toBe(true)
  expect(token ? releaseAutomationRunTerminalClosing(token) : false).toBe(true)
  expect(isAutomationRunTerminalClosing('pty-x')).toBe(false)
})

it('scopes exclusive claims and Keep refusal by incarnation so a successor is independent', () => {
  const firstClaim = { ptyId: 'pty-x', incarnationId: 'inc-1', operationId: 'op-1' }
  const successorClaim = { ptyId: 'pty-x', incarnationId: 'inc-2', operationId: 'op-2' }
  const first = acquireAutomationRunTerminalClosing(firstClaim)
  const successor = acquireAutomationRunTerminalClosing(successorClaim)
  expect(first).toMatchObject(firstClaim)
  expect(successor).toMatchObject(successorClaim)
  expect(keepRefusedByAutomationRunTerminalClosing('pty-x', 'inc-1')).toBe(true)
  expect(keepRefusedByAutomationRunTerminalClosing('pty-x', 'inc-2')).toBe(true)
  expect(keepRefusedByAutomationRunTerminalClosing('pty-x', 'inc-3')).toBe(false)
  expect(first ? releaseAutomationRunTerminalClosing(first) : false).toBe(true)
  expect(keepRefusedByAutomationRunTerminalClosing('pty-x', 'inc-1')).toBe(false)
  expect(successor ? releaseAutomationRunTerminalClosing(successor) : false).toBe(true)
})

it('leaves the terminal open when launch env requires protected recovery', async () => {
  const result = await closeAutomationRunTerminal(
    host({
      getAgentStatusRowsForPane: () => [
        statusRow({
          state: 'done',
          providerSessionOnly: false,
          paneKey: 'tab:leaf',
          runId: 'run-1',
          agentType: 'claude',
          providerSession: { key: 'session_id', id: 'sess-1' },
          launchConfig: {
            agentArgs: '--resume sess-1',
            agentEnv: { TERM: 'xterm', ANTHROPIC_API_KEY: 'sk-secret' }
          }
        })
      ]
    }),
    { expected, run, wanted: () => true, persistHistory: async () => true }
  )
  expect(closedReason(result)).toBe('history-unproven')
})

it('replays archived retirement only with affirmative exit proof and matching identity', async () => {
  const archivedRun: CloseAutomationRunTerminalInput['run'] = {
    ...run,
    terminalHistory: {
      worktreeId: 'ws-1',
      paneKey: 'tab:leaf',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'sess-1' },
      ptyId: 'pty-1',
      incarnationId: 'inc-1',
      executionHostId: 'local',
      operationId: 'op-replay',
      state: 'archived'
    }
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
    terminalHistory: {
      worktreeId: 'ws-1',
      paneKey: 'tab:leaf',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'sess-1' },
      ptyId: 'pty-1',
      incarnationId: 'inc-1',
      executionHostId: 'local',
      operationId: 'op-replay',
      state: 'archived'
    }
  }
  for (const readStopProof of [() => 'live' as const, () => 'unverifiable' as const]) {
    let retiredCalled = false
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
        persistHistory: async () => true
      }
    )
    expect(result.closed).toBe(false)
    expect(retiredCalled).toBe(false)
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
  const kept = await closeAutomationRunTerminal(
    host({
      getLivePtyForHandle: () => null,
      readCurrentRun: () => keptRun
    }),
    {
      expected,
      run: keptRun,
      wanted: () => true,
      persistHistory: async () => true
    }
  )
  expect(kept.closed).toBe(false)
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

it('does not let a same-operation waiter unclaim the owner', () => {
  const claim = { ptyId: 'pty-x', incarnationId: 'inc-1', operationId: 'op-1' }
  const owner = acquireAutomationRunTerminalClosing(claim)
  expect(owner).not.toBeNull()
  expect(acquireAutomationRunTerminalClosing(claim)).toBeNull()
  expect(releaseAutomationRunTerminalClosing({ ...claim, ownerId: 'forged' })).toBe(false)
  expect(isAutomationRunTerminalClosing('pty-x')).toBe(true)
  expect(owner ? releaseAutomationRunTerminalClosing(owner) : false).toBe(true)
})

it('does not release an in-flight owner when a second close fails before admit', async () => {
  const owner = acquireAutomationRunTerminalClosing({
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    operationId: 'op-A'
  })
  expect(owner).not.toBeNull()
  let admitted = false
  const result = await closeAutomationRunTerminal(
    host({
      stopAndWait: async (_ptyId, opts) => {
        admitted = opts.admit()
        return false
      }
    }),
    { expected, run, wanted: () => true, persistHistory: async () => true }
  )
  expect(admitted).toBe(false)
  expect(closedReason(result)).toBe('stop-refused')
  expect(isAutomationRunTerminalClosing('pty-1')).toBe(true)
  expect(owner ? releaseAutomationRunTerminalClosing(owner) : false).toBe(true)
})
