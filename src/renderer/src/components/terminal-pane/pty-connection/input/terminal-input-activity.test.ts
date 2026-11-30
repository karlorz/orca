import { expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import {
  initializeTerminalInputActivityState,
  installTerminalInputActivity,
  bindAcceptedTerminalInputActivity
} from './terminal-input-activity'

const record = vi.hoisted(() => vi.fn())
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ recordTerminalInput: record }) } }))
vi.mock('@/lib/pane-manager/terminal-output/terminal-write-pipeline-health', () => ({
  requestTerminalWritePipelineProbe: vi.fn()
}))

function fixture(coreSignal: boolean) {
  record.mockClear()
  let userInput: (() => void) | undefined
  const observe = vi.fn()
  const terminal = {
    _core: coreSignal
      ? {
          coreService: {
            onUserInput: (listener: () => void) => {
              userInput = listener
              return { dispose: vi.fn() }
            }
          }
        }
      : undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the input activity owner only reads the pane core signal, lifecycle fields and completion coordinator provided here.
  const session = {
    pane: { terminal },
    cacheKey: 'pane',
    disposed: false,
    agentCompletionCoordinator: { observeInputActivity: observe }
  } as unknown as ConnectPanePtySession
  initializeTerminalInputActivityState(session)
  installTerminalInputActivity(session)
  bindAcceptedTerminalInputActivity(session)
  return { session, userInput: () => userInput?.(), observe }
}

it('records real core input after forwarding, without counting synthetic terminal replies', async () => {
  const f = fixture(true)
  f.session.markAcceptedTerminalInputSent()
  expect(record).not.toHaveBeenCalled()
  f.userInput()
  expect(record).not.toHaveBeenCalled()
  f.session.markAcceptedTerminalInputSent()
  await Promise.resolve()
  expect(record).toHaveBeenCalledExactlyOnceWith('pane')
  expect(f.observe).toHaveBeenCalledTimes(2)
  f.session.userInputActivityDisposable?.dispose()
})

it('retains accepted-input tracking when the core user-input signal is absent', () => {
  const f = fixture(false)
  f.session.markAcceptedTerminalInputSent()
  expect(record).toHaveBeenCalledExactlyOnceWith('pane')
})

it('does not publish delayed input activity after the pane is disposed', async () => {
  const f = fixture(true)
  f.userInput()
  f.session.disposed = true
  await Promise.resolve()
  expect(record).not.toHaveBeenCalled()
  f.session.userInputActivityDisposable?.dispose()
})
