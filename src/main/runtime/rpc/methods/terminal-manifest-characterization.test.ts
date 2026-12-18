import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { TERMINAL_METHODS } from './terminal'
import { eraseRpcMethods } from '../core'
import {
  TerminalMultiplexLegacyAckFrame,
  TerminalMultiplexSubscribeFrame
} from './terminal/stream-schemas'

function schemaFor(name: string) {
  const method = eraseRpcMethods(TERMINAL_METHODS).find((candidate) => candidate.name === name)
  if (!method?.params) {
    throw new Error(`Missing terminal schema: ${name}`)
  }
  return method.params
}
async function invoke(name: string, params: unknown, runtime: Partial<OrcaRuntimeService>) {
  const method = eraseRpcMethods(TERMINAL_METHODS).find((candidate) => candidate.name === name)
  if (!method?.params || 'stream' in method) {
    throw new Error(`Missing unary terminal method: ${name}`)
  }
  return method.handler(method.params.parse(params), { runtime: runtime as OrcaRuntimeService })
}

describe('terminal RPC manifest characterization', () => {
  it('keeps legacy coercion and viewport-boundary differences', () => {
    expect(schemaFor('terminal.list').parse({ limit: 'invalid' })).toEqual({})
    expect(schemaFor('terminal.split').parse({ terminal: 'term', direction: 'diagonal' })).toEqual({
      terminal: 'term'
    })
    expect(() => schemaFor('terminal.rename').parse({ terminal: 'term' })).toThrow()
    expect(schemaFor('terminal.rename').parse({ terminal: 'term', title: '' })).toEqual({
      terminal: 'term',
      title: ''
    })
    expect(() =>
      schemaFor('terminal.updateViewport').parse({
        terminal: 'term',
        client: { id: 'client' },
        viewport: { cols: 1025, rows: 120 }
      })
    ).toThrow()
    expect(() =>
      schemaFor('terminal.updateViewport').parse({
        terminal: 'term',
        client: { id: 'client' },
        viewport: { cols: 1024, rows: 500 }
      })
    ).not.toThrow()
    expect(() =>
      schemaFor('terminal.subscribe').parse({
        terminal: 'term',
        viewport: { cols: 1000, rows: 500 }
      })
    ).not.toThrow()
    expect(() =>
      schemaFor('terminal.setDisplayMode').parse({
        terminal: 'term',
        mode: 'auto',
        viewport: { cols: 1001, rows: 501 }
      })
    ).not.toThrow()
  })

  it('keeps multiplex control objects strict while subscribe remains skew-tolerant', () => {
    expect(TerminalMultiplexLegacyAckFrame.safeParse({ bytes: 1, future: true }).success).toBe(
      false
    )
    expect(
      TerminalMultiplexSubscribeFrame.parse({
        streamId: 1,
        terminal: 'term',
        futureCapability: 1
      })
    ).toEqual({ streamId: 1, terminal: 'term' })
  })

  it('returns execution-host authority from lifecycle handlers without reinterpretation', async () => {
    const pane = {
      handle: 'term-pane',
      executionHostId: 'ssh-host',
      hostPlatform: 'win32'
    }
    const recovered = {
      handle: 'term-recovered',
      executionHostId: 'folder-host',
      hostPlatform: 'linux'
    }
    const shown = {
      handle: 'term-shown',
      executionHostId: 'ssh-host',
      hostPlatform: 'win32'
    }
    const split = {
      handle: 'term-split',
      executionHostId: 'folder-host',
      hostPlatform: 'linux'
    }
    const runtime = {
      answerLayoutWrite: async (request: () => Promise<object>) => ({
        ...(await request()),
        frameSeq: 0
      }),
      resolveTerminalPane: vi.fn(() => pane),
      recoverTerminalPane: vi.fn(async () => recovered),
      showTerminal: vi.fn(async () => shown),
      splitTerminal: vi.fn(async () => split)
    } as unknown as Partial<OrcaRuntimeService>

    runtime.terminalHolderOfHandle = vi.fn(() => undefined)

    await expect(invoke('terminal.resolvePane', { paneKey: 'pane' }, runtime)).resolves.toEqual({
      terminal: pane
    })
    await expect(
      invoke('terminal.recoverPane', { paneKey: 'pane', worktreeId: 'folder-worktree' }, runtime)
    ).resolves.toEqual({ terminal: recovered })
    await expect(invoke('terminal.show', { terminal: 'term' }, runtime)).resolves.toEqual({
      terminal: shown
    })
    await expect(invoke('terminal.split', { terminal: 'term' }, runtime)).resolves.toEqual({
      split,
      frameSeq: 0
    })
  })

  it('keeps remote and folder selectors opaque through terminal.create', async () => {
    const created = {
      handle: 'term-created',
      executionHostId: 'ssh-host',
      hostPlatform: 'win32'
    }
    const createTerminal = vi.fn(async () => created)
    const runtime = {
      answerLayoutWrite: async (request: () => Promise<object>) => ({
        ...(await request()),
        frameSeq: 0
      }),
      dedupeTerminalCreate: vi.fn(
        async (
          _owner: string,
          selector: string | undefined,
          _mutationId: string | undefined,
          _reconcile: boolean,
          create: (selector: string | undefined, preAllocatedHandle?: string) => Promise<unknown>
        ) => create(selector, 'term-preallocated')
      ),
      createTerminal
    } as unknown as Partial<OrcaRuntimeService>
    runtime.tabListHolderOf = vi.fn(async () => undefined)
    const selector = 'ssh://windows-host/C:/Users/dev/repo'

    await expect(
      invoke(
        'terminal.create',
        { worktree: selector, clientMutationId: 'mutation', command: 'provider resume-token' },
        runtime
      )
    ).resolves.toEqual({ terminal: created, frameSeq: 0 })
    expect(createTerminal).toHaveBeenCalledWith(
      selector,
      expect.objectContaining({
        command: 'provider resume-token',
        preAllocatedHandle: 'term-preallocated'
      })
    )
  })
})
