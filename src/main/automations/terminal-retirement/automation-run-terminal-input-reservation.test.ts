import { expect, it } from 'vitest'
import {
  hasAutomationRunTerminalInputReservation,
  releaseAutomationRunTerminalInput,
  reserveAutomationRunTerminalInput
} from './automation-run-terminal-input-reservation'

it('counts reservations until the last release', () => {
  reserveAutomationRunTerminalInput('pty-r')
  reserveAutomationRunTerminalInput('pty-r')
  expect(hasAutomationRunTerminalInputReservation('pty-r')).toBe(true)
  releaseAutomationRunTerminalInput('pty-r')
  expect(hasAutomationRunTerminalInputReservation('pty-r')).toBe(true)
  releaseAutomationRunTerminalInput('pty-r')
  expect(hasAutomationRunTerminalInputReservation('pty-r')).toBe(false)
})
