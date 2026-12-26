import { describe, expect, it } from 'vitest'
import { capturePtyIncarnationIds, finishGuardedPtyStop } from './terminal-gc-close-stop-fence'
import { endedTerminalsForMainLayoutClose } from '../../../session-tabs/layout/main-layout-close-command'

describe('incarnation capture before layout await', () => {
  it('collects only the tab pane and dormant ids, not the rest of the map', () => {
    const { ended, addressedPtyId } = endedTerminalsForMainLayoutClose({
      panes: [
        { leafId: 'leaf-a', ptyId: 'pty-a' },
        { leafId: 'leaf-b', ptyId: 'pty-b' }
      ],
      leafId: 'leaf-a',
      wholeTab: true,
      addressedPtyId: 'pty-a',
      dormant: ['ssh:dormant']
    })
    expect(addressedPtyId).toBe('pty-a')
    expect(ended.sort()).toEqual(['pty-a', 'pty-b', 'ssh:dormant'].sort())
  })

  it('refuses stop when the addressed incarnation changes after the pre-await capture', async () => {
    const ptys = new Map<string, { incarnationId: string; lastOutputAt: number | null }>([
      ['pty-a', { incarnationId: 'gen-1', lastOutputAt: null }],
      ['pty-other', { incarnationId: 'other-1', lastOutputAt: null }]
    ])
    const host = {
      ptysById: { get: (id: string) => ptys.get(id) },
      stopExplicitlyClosedTabPtys: async () => ({ stopped: true })
    }
    const captured = capturePtyIncarnationIds(host.ptysById, ['pty-a'])
    await Promise.resolve()
    ptys.set('pty-a', { incarnationId: 'gen-2', lastOutputAt: null })
    await expect(
      finishGuardedPtyStop(host, 'term_1', ['pty-a'], 'pty-a', captured)
    ).rejects.toThrow('terminal_handle_stale')
  })

  it('refuses stop when a live id in the stop list was absent from capture', async () => {
    const ptys = new Map<string, { incarnationId: string; lastOutputAt: number | null }>([
      ['pty-a', { incarnationId: 'gen-1', lastOutputAt: null }],
      ['pty-other', { incarnationId: 'other-1', lastOutputAt: null }]
    ])
    const host = {
      ptysById: { get: (id: string) => ptys.get(id) },
      stopExplicitlyClosedTabPtys: async () => ({ stopped: true })
    }
    const captured = capturePtyIncarnationIds(host.ptysById, ['pty-a'])
    await expect(
      finishGuardedPtyStop(host, 'term_1', ['pty-a', 'pty-other'], 'pty-a', captured)
    ).rejects.toThrow('terminal_handle_stale')
  })

  it('refuses stop when a captured nonaddressed incarnation is replaced after capture', async () => {
    const ptys = new Map<string, { incarnationId: string; lastOutputAt: number | null }>([
      ['pty-a', { incarnationId: 'gen-1', lastOutputAt: null }],
      ['pty-b', { incarnationId: 'gen-b1', lastOutputAt: null }]
    ])
    let stopped = false
    const host = {
      ptysById: { get: (id: string) => ptys.get(id) },
      stopExplicitlyClosedTabPtys: async () => {
        stopped = true
        return { stopped: true }
      }
    }
    const captured = capturePtyIncarnationIds(host.ptysById, ['pty-a', 'pty-b'])
    ptys.set('pty-b', { incarnationId: 'gen-b2', lastOutputAt: null })
    await expect(
      finishGuardedPtyStop(host, 'term_1', ['pty-a', 'pty-b'], 'pty-a', captured)
    ).rejects.toThrow('terminal_handle_stale')
    expect(stopped).toBe(false)
  })

  it('rechecks wanted immediately before stop and does not stop when it is false', async () => {
    const ptys = new Map<string, { incarnationId: string; lastOutputAt: number | null }>([
      ['pty-a', { incarnationId: 'gen-1', lastOutputAt: null }]
    ])
    let stopped = false
    let admit = true
    const host = {
      ptysById: { get: (id: string) => ptys.get(id) },
      stopExplicitlyClosedTabPtys: async () => {
        stopped = true
        return { stopped: true }
      }
    }
    const captured = capturePtyIncarnationIds(host.ptysById, ['pty-a'])
    await Promise.resolve()
    admit = false
    await expect(
      finishGuardedPtyStop(host, 'term_1', ['pty-a'], 'pty-a', captured, {
        expectedIncarnationId: 'gen-1',
        wanted: () => admit
      })
    ).rejects.toThrow('automation_run_terminal_unwanted')
    expect(stopped).toBe(false)
  })
})
