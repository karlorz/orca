import { describe, it, expect, vi } from 'vitest'
import type * as AgentStatusModule from '@/lib/agent-status/aggregation/worktree-agent-status'
import { createTestStore, seedStore } from '../testing/app-store-test-fixture'
import { makeTab } from '../terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from './worktrees/worktree.test-fixture'

const mockUnregisterPtyDataHandlers = vi.hoisted(() => vi.fn<() => unknown[]>(() => []))
const mockRestorePtyDataHandlersAfterFailedShutdown = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}))

vi.mock('@/components/terminal-pane/pty-transport/delivery/pty-dispatcher', () => ({
  restorePtyDataHandlersAfterFailedShutdown: mockRestorePtyDataHandlersAfterFailedShutdown,
  unregisterPtyDataHandlers: mockUnregisterPtyDataHandlers
}))

vi.mock('@/lib/agent-status/aggregation/worktree-agent-status', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentStatusModule>()
  return {
    ...actual,
    detectAgentStatusFromTitle: vi.fn().mockReturnValue(null)
  }
})

vi.stubGlobal('window', {
  api: {
    settings: { set: vi.fn().mockResolvedValue(undefined) },
    worktrees: { updateMeta: vi.fn().mockResolvedValue({}) },
    cache: {
      getGitHub: vi.fn().mockResolvedValue(null),
      setGitHub: vi.fn().mockResolvedValue(undefined)
    }
  }
})

// Why: CLI-spawned terminals stamp ORCA_PANE_KEY at spawn; renderer must adopt the tab under that id so hook events route correctly.
describe('createTab tabId hint', () => {
  it('uses the supplied id when no collision exists', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt-hint'
    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', hostId: 'local', path: '/path/wt-hint' })]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    const hintedId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const tab = store.getState().createTab(wt, undefined, undefined, { id: hintedId })

    expect(tab.id).toBe(hintedId)
  })

  it('rejects a taken id instead of minting a fresh one', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt-collision'
    const existingId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: wt, repoId: 'repo1', hostId: 'local', path: '/path/wt-collision' })
        ]
      },
      tabsByWorktree: {
        [wt]: [makeTab({ id: existingId, worktreeId: wt })]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    const before = store.getState().tabsByWorktree

    expect(() => store.getState().createTab(wt, undefined, undefined, { id: existingId })).toThrow(
      `Terminal tab ${existingId} already exists`
    )
    expect(store.getState().tabsByWorktree).toBe(before)
  })

  it('treats tab ids as global and rejects hints that collide in another worktree', () => {
    const store = createTestStore()
    const wtA = 'repo1::/path/wt-a'
    const wtB = 'repo1::/path/wt-b'
    const existingId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: wtA, repoId: 'repo1', hostId: 'local', path: '/path/wt-a' }),
          makeWorktree({ id: wtB, repoId: 'repo1', hostId: 'local', path: '/path/wt-b' })
        ]
      },
      tabsByWorktree: {
        [wtB]: [makeTab({ id: existingId, worktreeId: wtB })]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    expect(() => store.getState().createTab(wtA, undefined, undefined, { id: existingId })).toThrow(
      `Terminal tab ${existingId} already exists`
    )
    expect(store.getState().tabsByWorktree[wtA]).toBeUndefined()
  })

  it('ignores empty string hints instead of persisting an unusable tab id', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt-empty-hint'
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: wt, repoId: 'repo1', hostId: 'local', path: '/path/wt-empty-hint' })
        ]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const tab = store.getState().createTab(wt, undefined, undefined, { id: '' })
      expect(tab.id).not.toBe('')
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('ignores web mirror id hints instead of making them canonical host tab ids', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt-web-hint'
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: wt, repoId: 'repo1', hostId: 'local', path: '/path/wt-web-hint' })
        ]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    const hintedId = 'web-terminal-host-tab-1'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const tab = store.getState().createTab(wt, undefined, undefined, { id: hintedId })
      expect(tab.id).not.toBe(hintedId)
      expect(tab.id).not.toMatch(/^web-terminal-/)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('pins a caller-supplied leaf without pending startup so the pane key stays stable', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt-leaf-hint'
    const tabId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const leafId = '11111111-1111-4111-8111-111111111111'
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: wt, repoId: 'repo1', hostId: 'local', path: '/path/wt-leaf-hint' })
        ]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    const tab = store.getState().createTab(wt, undefined, undefined, {
      id: tabId,
      initialLeafId: leafId,
      launchAgent: 'claude'
    })

    expect(tab.id).toBe(tabId)
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(leafId)
  })
})
