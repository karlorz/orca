import { afterEach, expect, it, vi } from 'vitest'
import { WRITE_ACCEPTED } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import {
  acquireAutomationRunTerminalClosing,
  releaseAutomationRunTerminalClosing
} from '../../../automations/terminal-retirement/automation-run-terminal-closing'
import { hasAutomationRunTerminalInputReservation } from '../../../automations/terminal-retirement/automation-run-terminal-input-reservation'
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
  }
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
  expect(recordInput).not.toHaveBeenCalled()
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
