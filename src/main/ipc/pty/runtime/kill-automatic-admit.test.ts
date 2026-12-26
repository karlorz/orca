import { afterEach, describe, expect, it, vi } from 'vitest'
import { ptyIncarnationById } from '../provider/ownership-state'
import { stopAndWaitPtyFromRuntimeController } from './kill'
import type { PtyRuntimeControllerDeps } from './controller-deps'

vi.mock('../provider/registry', () => ({
  getProviderForPty: () => ({ onExit: () => () => {}, shutdown: async () => {} }),
  getPtySshConnectionId: () => null,
  resolvePtyExecutionHost: () => 'local',
  hasPtyProviderForInspection: () => false
}))

vi.mock('../provider/liveness', () => ({
  isPtyAlreadyGoneError: () => false,
  delay: async () => undefined,
  verifyPtyStopped: async () => true
}))

describe('automatic stop admission at last shutdown dispatch', () => {
  afterEach(() => {
    ptyIncarnationById.delete('pty-1')
  })

  it('does not shut down when admit is false after startup and clears the stop mark', async () => {
    ptyIncarnationById.set('pty-1', 'inc-1')
    const shutdown = vi.fn(async () => true)
    const runtime = {
      markPtyStopRequested: vi.fn(),
      clearPtyStopRequest: vi.fn(),
      markPtyLivenessLive: vi.fn()
    }
    let admit = true
    const startup = Promise.resolve().then(() => {
      admit = false
    })
    const stopped = await stopAndWaitPtyFromRuntimeController(
      {
        runtime,
        store: {},
        getLocalPtyProviderStartupPromise: () => startup,
        shutdownProviderAndDetectExit: shutdown,
        finishPtyShutdown: () => undefined
      } as unknown as PtyRuntimeControllerDeps,
      'pty-1',
      {
        keepHistory: true,
        expectedIncarnationId: 'inc-1',
        admit: () => admit
      }
    )
    expect(stopped).toBe(false)
    expect(shutdown).not.toHaveBeenCalled()
    expect(runtime.markPtyStopRequested).not.toHaveBeenCalled()
    expect(runtime.clearPtyStopRequest).toHaveBeenCalledWith('pty-1')
  })

  it('marks stop requested only after admit succeeds, then shuts down', async () => {
    ptyIncarnationById.set('pty-1', 'inc-1')
    const order: string[] = []
    const runtime = {
      markPtyStopRequested: vi.fn(() => {
        order.push('mark')
      }),
      clearPtyStopRequest: vi.fn(),
      markPtyLivenessLive: vi.fn()
    }
    const stopped = await stopAndWaitPtyFromRuntimeController(
      {
        runtime,
        store: {},
        getLocalPtyProviderStartupPromise: () => Promise.resolve(),
        shutdownProviderAndDetectExit: async () => {
          order.push('shutdown')
          return true
        },
        finishPtyShutdown: () => undefined,
        rememberSyntheticKillExit: () => {},
        sendPtyExitToRenderer: () => {}
      } as unknown as PtyRuntimeControllerDeps,
      'pty-1',
      {
        keepHistory: true,
        expectedIncarnationId: 'inc-1',
        admit: () => {
          order.push('admit')
          return true
        }
      }
    )
    expect(stopped).toBe(true)
    expect(order).toEqual(['admit', 'mark', 'shutdown'])
  })
})
