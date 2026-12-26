import { expect, it } from 'vitest'
import { stopUnownedPtyOnce, type OrphanPtyStopHost } from './layout-command-pane-starts'

function host(live: {
  ptyId: string
  worktreeId: string
  incarnationId: string
}): OrphanPtyStopHost & { killed: string[] } {
  const killed: string[] = []
  return {
    killed,
    owner: {},
    ptysById: new Map([
      [
        live.ptyId,
        { connected: true, worktreeId: live.worktreeId, incarnationId: live.incarnationId }
      ]
    ]),
    ptyController: {
      kill(ptyId: string) {
        killed.push(ptyId)
        return true
      }
    },
    getLeavesForPty: () => [],
    isPtyStopRequested: () => false,
    markPtyStopRequested: () => {},
    clearPtyStopRequest: () => {}
  }
}

it('does not kill a successor incarnation after an already-proved fenced stop', async () => {
  const proved = { ptyId: 'pty-1', worktreeId: 'ws-1', incarnationId: 'inc-1' }
  await Promise.resolve()
  const successor = host({ ...proved, incarnationId: 'inc-2' })
  expect(
    stopUnownedPtyOnce(successor, {
      ...proved,
      requireExactIncarnation: true
    })
  ).toBe(false)
  expect(successor.killed).toEqual([])
})
