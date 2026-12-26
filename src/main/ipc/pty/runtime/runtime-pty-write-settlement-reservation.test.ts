import { afterEach, expect, it, vi } from 'vitest'
import { WRITE_ACCEPTED } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { hasAutomationRunTerminalInputReservation } from '../../../automations/terminal-retirement/automation-run-terminal-input-reservation'
import { writePtyFromRuntimeController } from './runtime-pty-write'

const provider = vi.hoisted(() => ({
  writeWithSettlement: vi.fn<() => WriteSettlement | Promise<WriteSettlement>>()
}))

vi.mock('../provider/registry', () => ({ getProviderForPty: () => provider }))

afterEach(() => {
  provider.writeWithSettlement.mockReset()
})

it('holds close admission while the provider is settling an accepted runtime write', async () => {
  let settle: (value: WriteSettlement) => void = () => {}
  provider.writeWithSettlement.mockReturnValue(
    new Promise<WriteSettlement>((resolve) => {
      settle = resolve
    })
  )
  const pending = writePtyFromRuntimeController({}, 'settling-write', 'task\r', 'driving', {
    waitForSettlement: true
  })
  const reservedWhileSettling = hasAutomationRunTerminalInputReservation('settling-write')
  settle(WRITE_ACCEPTED)
  expect(await pending).toEqual({ outcome: 'accepted' })
  expect(reservedWhileSettling).toBe(true)
  expect(hasAutomationRunTerminalInputReservation('settling-write')).toBe(false)
})

it('reserves a settled write before it waits behind a held input delivery', async () => {
  let releaseHeld: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    releaseHeld = resolve
  })
  provider.writeWithSettlement.mockReturnValue(WRITE_ACCEPTED)
  const pending = writePtyFromRuntimeController(
    { pendingHeldInputWriteByPty: new Map([['queued-write', held]]) },
    'queued-write',
    'task\r',
    'orchestration',
    { waitForSettlement: true }
  )
  const reservedWhileQueued = hasAutomationRunTerminalInputReservation('queued-write')
  releaseHeld()
  expect(await pending).toEqual({ outcome: 'accepted' })
  expect(reservedWhileQueued).toBe(true)
  expect(hasAutomationRunTerminalInputReservation('queued-write')).toBe(false)
})

it('releases only the rejected write reservation when another write remains unsettled', async () => {
  let accept: (value: WriteSettlement) => void = () => {}
  let reject: (reason: Error) => void = () => {}
  provider.writeWithSettlement
    .mockReturnValueOnce(
      new Promise<WriteSettlement>((resolve) => {
        accept = resolve
      })
    )
    .mockReturnValueOnce(
      new Promise<WriteSettlement>((_resolve, rejectWrite) => {
        reject = rejectWrite
      })
    )
  const accepted = writePtyFromRuntimeController({}, 'overlapping-write', 'first\r', 'driving', {
    waitForSettlement: true
  })
  const rejected = writePtyFromRuntimeController({}, 'overlapping-write', 'second\r', 'driving', {
    waitForSettlement: true
  })
  const rejection = expect(rejected).rejects.toThrow('settlement unavailable')
  reject(new Error('settlement unavailable'))
  await rejection
  const reservedAfterRejection = hasAutomationRunTerminalInputReservation('overlapping-write')
  accept(WRITE_ACCEPTED)
  expect(await accepted).toEqual({ outcome: 'accepted' })
  expect(reservedAfterRejection).toBe(true)
  expect(hasAutomationRunTerminalInputReservation('overlapping-write')).toBe(false)
})

it('records settled input before handing it to the provider', () => {
  const recordInput = vi.fn()
  provider.writeWithSettlement.mockImplementation(() => {
    expect(recordInput).toHaveBeenCalledWith('ordered-write', 'driving', 'task\r')
    return WRITE_ACCEPTED
  })
  const result = writePtyFromRuntimeController(
    {
      runtime: { terminalRunFacts: { recordInput } }
    } as unknown as Parameters<typeof writePtyFromRuntimeController>[0],
    'ordered-write',
    'task\r',
    'driving',
    { waitForSettlement: true }
  )
  expect(result).toEqual(WRITE_ACCEPTED)
  expect(recordInput).toHaveBeenCalledTimes(1)
  expect(hasAutomationRunTerminalInputReservation('ordered-write')).toBe(false)
})
