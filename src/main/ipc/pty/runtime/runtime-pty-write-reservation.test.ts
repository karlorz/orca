import { afterEach, expect, it, vi } from 'vitest'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import {
  acquireAutomationRunTerminalClosing,
  releaseAutomationRunTerminalClosing
} from '../../../automations/terminal-retirement/automation-run-terminal-closing'
import { hasAutomationRunTerminalInputReservation } from '../../../automations/terminal-retirement/automation-run-terminal-input-reservation'
import { closeAutomationRunTerminal } from '../../../automations/terminal-retirement/close-automation-run-terminal'
import type {
  CloseAutomationRunTerminalHost,
  CloseAutomationRunTerminalInput
} from '../../../automations/terminal-retirement/close-automation-run-terminal'
import { localAutomationRunRecoveryOriginAllowed } from '../../../automations/terminal-retirement/automation-run-terminal-recovery'
import { writePtyFromRuntimeController } from './runtime-pty-write'

const mocks = vi.hoisted(() => ({
  writeWithSettlement: vi.fn()
}))

vi.mock('../provider/registry', () => ({
  getProviderForPty: () => ({
    writeWithSettlement: mocks.writeWithSettlement,
    write: () => true
  })
}))

afterEach(() => {
  mocks.writeWithSettlement.mockReset()
})

function deps(recordInput = vi.fn()) {
  return {
    runtime: {
      terminalRunFacts: { recordInput }
    },
    pendingHeldInputWriteByPty: new Map<string, Promise<void>>()
  } as unknown as Parameters<typeof writePtyFromRuntimeController>[0]
}

it('holds a reservation across a deferred provider settlement until it resolves', async () => {
  let resolveWrite: ((value: typeof WRITE_ACCEPTED) => void) | undefined
  mocks.writeWithSettlement.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveWrite = resolve
      })
  )
  const recordInput = vi.fn()
  const ptyId = 'pty-deferred-settle'
  const pending = writePtyFromRuntimeController(deps(recordInput), ptyId, 'echo', 'query-reply', {
    waitForSettlement: true
  })
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(true)
  expect(recordInput).toHaveBeenCalledTimes(1)
  expect(recordInput.mock.invocationCallOrder.at(0) ?? -1).toBeLessThan(
    mocks.writeWithSettlement.mock.invocationCallOrder.at(0) ?? 0
  )
  resolveWrite?.(WRITE_ACCEPTED)
  await pending
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
  expect(recordInput).toHaveBeenCalledTimes(1)
})

it('releases the reservation when the provider settlement rejects', async () => {
  mocks.writeWithSettlement.mockRejectedValue(new Error('transport gone'))
  const ptyId = 'pty-rejected-settle'
  await expect(
    writePtyFromRuntimeController(deps(), ptyId, 'echo', 'query-reply', { waitForSettlement: true })
  ).rejects.toThrow('transport gone')
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
})

it('refuses new runtime writes before reserving once closing is claimed', async () => {
  const ptyId = 'pty-closing-write'
  const token = acquireAutomationRunTerminalClosing({
    ptyId,
    incarnationId: 'inc-1',
    operationId: 'op-close'
  })
  expect(token).not.toBeNull()
  try {
    const result = writePtyFromRuntimeController(deps(), ptyId, 'echo', 'query-reply', {
      waitForSettlement: true
    })
    expect(result).toMatchObject({ outcome: 'refused' })
    expect(mocks.writeWithSettlement).not.toHaveBeenCalled()
    expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
  } finally {
    if (token) {
      releaseAutomationRunTerminalClosing(token)
    }
  }
})

it('refuses stop throughout deferred provider settlement and admits once settled', async () => {
  const ptyId = 'pty-settle-stop-refusal'
  let settle: (value: typeof WRITE_ACCEPTED) => void = () => {}
  mocks.writeWithSettlement.mockReturnValue(
    new Promise((resolve) => {
      settle = resolve
    })
  )
  const recordInput = vi.fn()
  const pending = writePtyFromRuntimeController(deps(recordInput), ptyId, 'task\r', 'driving', {
    waitForSettlement: true
  })
  const lifecycle: NonNullable<CloseAutomationRunTerminalInput['run']['terminalAutoClose']> = {
    paneKey: 'tab:leaf',
    ptyId,
    incarnationId: 'inc-1',
    workspaceId: 'ws-1',
    closesAt: 1,
    kept: false,
    activityGeneration: 0
  }
  let currentRun: CloseAutomationRunTerminalInput['run'] = {
    id: 'run-1',
    automationId: 'auto-1',
    status: 'completed',
    workspaceId: 'ws-1',
    outputSnapshot: null,
    terminalAutoClose: lifecycle
  }
  let stopCalls = 0
  let retireCalls = 0
  const persisted: string[] = []
  const closeHost: CloseAutomationRunTerminalHost = {
    getTerminalHandleForPaneKey: () => 'term-1',
    getTerminalPtyIdForHandle: () => ptyId,
    getAgentStatusRowsForPane: () => [
      {
        state: 'done',
        prompt: '',
        connectionId: null,
        receivedAt: 1,
        stateStartedAt: 1,
        paneKey: 'tab:leaf',
        runId: 'run-1',
        agentType: 'claude',
        providerSession: { key: 'session_id', id: 'sess-1' },
        launchConfig: { agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm' } },
        backgroundCommands: [],
        subagents: []
      }
    ],
    getLivePtyForHandle: () => ({ pty: { ptyId, worktreeId: 'ws-1', incarnationId: 'inc-1' } }),
    hasHeldInput: (id) => hasAutomationRunTerminalInputReservation(id),
    subprocessState: () => 'none',
    readExecutionHostId: () => 'local',
    canRecoverHistory: (origin) => localAutomationRunRecoveryOriginAllowed(origin),
    readRecoveryAccount: () => ({ accountId: 'acct-1' }),
    stopAndWait: async (_id, opts) => {
      if (!opts.admit()) {
        return false
      }
      stopCalls += 1
      return true
    },
    retireExitedSurface: async () => {
      retireCalls += 1
      return true
    },
    readTypedInputRevision: () => 0,
    readCurrentRun: () => currentRun,
    readStopProof: () => 'exited'
  }

  const during = await closeAutomationRunTerminal(closeHost, {
    expected: { paneKey: 'tab:leaf', workspaceId: 'ws-1', ptyId, incarnationId: 'inc-1' },
    run: currentRun,
    wanted: () => true,
    persistHistory: async (history) => {
      persisted.push(history.state)
      return true
    }
  })
  expect(during).toEqual({ closed: false, reason: 'work-busy' })
  expect(stopCalls).toBe(0)
  expect(retireCalls).toBe(0)
  expect(persisted).toEqual([])
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(true)
  expect(recordInput).toHaveBeenCalledTimes(1)

  settle(WRITE_ACCEPTED)
  expect(await pending).toEqual({ outcome: 'accepted' })
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
  expect(recordInput).toHaveBeenCalledTimes(1)

  const after = await closeAutomationRunTerminal(closeHost, {
    expected: { paneKey: 'tab:leaf', workspaceId: 'ws-1', ptyId, incarnationId: 'inc-1' },
    run: currentRun,
    wanted: () => true,
    persistHistory: async (history) => {
      persisted.push(history.state)
      currentRun = { ...currentRun, terminalHistory: history }
      return true
    }
  })
  expect(after.closed).toBe(true)
  expect(stopCalls).toBe(1)
  expect(retireCalls).toBe(1)
})

it('holds reservation through unverifiable/refused/thrown outcomes and records handoff once', async () => {
  const ptyId = 'pty-indeterminate-settle'
  const recUnverifiable = vi.fn()
  mocks.writeWithSettlement.mockResolvedValueOnce(writeUnverifiable('settlement_timeout', true))
  const pendingUnverifiable = writePtyFromRuntimeController(
    deps(recUnverifiable),
    ptyId,
    'echo',
    'driving',
    { waitForSettlement: true }
  )
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(true)
  expect(recUnverifiable).toHaveBeenCalledTimes(1)
  const unverifiable = await pendingUnverifiable
  expect(unverifiable).toMatchObject({ outcome: 'unverifiable' })
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
  expect(recUnverifiable).toHaveBeenCalledTimes(1)

  const recRefused = vi.fn()
  mocks.writeWithSettlement.mockReturnValueOnce(writeRefused('transport_queue_full'))
  const refused = await writePtyFromRuntimeController(deps(recRefused), ptyId, 'echo', 'driving', {
    waitForSettlement: true
  })
  expect(refused).toMatchObject({ outcome: 'refused' })
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
  expect(recRefused).toHaveBeenCalledTimes(1)

  const recThrow = vi.fn()
  mocks.writeWithSettlement.mockImplementationOnce(() => {
    throw new Error('sync transport throw')
  })
  const thrown = writePtyFromRuntimeController(deps(recThrow), ptyId, 'echo', 'driving', {
    waitForSettlement: true
  })
  expect(thrown).toMatchObject({ outcome: 'unverifiable' })
  expect(hasAutomationRunTerminalInputReservation(ptyId)).toBe(false)
  expect(recThrow).toHaveBeenCalledTimes(1)
})
