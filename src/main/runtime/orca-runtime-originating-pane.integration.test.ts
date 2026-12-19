import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from './construction/runtime-desktop-surface'
import { bindPaneFirst } from './terminal/layout/bind-first-pane.test-fixture'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-30T00:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  setRuntimeDesktopSurface(null)
})
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  AgentStatusObservedPaneIdentities,
  recordObservedAgentStatusPaneIdentity
} from './terminal/identity/agent-status-observed-pane-identity'
import { OrcaRuntimeService } from './orca-runtime'
import {
  createMobileCreateTestNotifier,
  makeRuntimeStoreWithWorkspaceSession,
  makeWorkspaceSessionWithHeadlessTerminal,
  TEST_WORKTREE_ID,
  TEST_WORKTREE_PATH,
  HEADLESS_LEAF_ID
} from './terminal/focus/session-owner-runtime.test-fixture'

async function makeOriginRuntime() {
  const { runtimeStore: store } = makeRuntimeStoreWithWorkspaceSession(
    makeWorkspaceSessionWithHeadlessTerminal()
  )
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const rows: AgentStatusIpcPayload[] = []
  const observed = new AgentStatusObservedPaneIdentities()
  const runtime = new OrcaRuntimeService(store, undefined, {
    getAgentStatusSnapshot: () => rows,
    readObservedAgentStatusPaneIdentity: (paneKey) => observed.read(paneKey)
  })
  Object.assign(runtime, {
    resolveGitWorktreeSelector: vi.fn(async (selector: string) => {
      expect(selector).toBe(`id:${TEST_WORKTREE_ID}`)
      return { id: TEST_WORKTREE_ID, git: { path: TEST_WORKTREE_PATH } }
    })
  })
  const tabId = 'host-tab'
  const ptyId = 'origin-pty'
  const incarnationId = 'origin-incarnation'
  const paneKey = `${tabId}:${HEADLESS_LEAF_ID}`
  runtime.attachWindow(1)
  bindPaneFirst(runtime, {
    worktreeId: TEST_WORKTREE_ID,
    ptyId,
    tabId,
    leafId: HEADLESS_LEAF_ID,
    incarnationId
  })
  runtime.syncWindowGraph(1, {
    tabs: [
      {
        tabId,
        worktreeId: TEST_WORKTREE_ID,
        title: 'Origin',
        activeLeafId: HEADLESS_LEAF_ID,
        layout: { type: 'leaf', leafId: HEADLESS_LEAF_ID }
      }
    ],
    leaves: [
      { tabId, leafId: HEADLESS_LEAF_ID, worktreeId: TEST_WORKTREE_ID, ptyId, paneRuntimeId: 1 }
    ]
  })
  runtime.registerPty(ptyId, TEST_WORKTREE_ID, null, {
    tabId,
    leafId: HEADLESS_LEAF_ID,
    incarnationId,
    agentLaunchAuthority: { launchToken: 'origin-launch', launchAgent: 'grok' }
  })
  const [terminal] = (await runtime.listTerminals()).terminals
  rows.push({
    paneKey,
    tabId,
    worktreeId: TEST_WORKTREE_ID,
    connectionId: null,
    agentType: 'grok',
    prompt: 'Origin probe',
    state: 'done',
    stateStartedAt: Date.parse('2026-11-30T00:00:00Z'),
    receivedAt: Date.parse('2026-11-30T00:00:00Z'),
    evidenceObservedAt: Date.parse('2026-11-30T00:00:00Z'),
    providerSession: { key: 'session_id', id: 'origin-session' },
    terminalHandle: terminal.handle,
    observation: {
      origin: 'hook',
      kind: 'transition',
      authorityId: 'test-host',
      incarnation: 1,
      revision: 1,
      observedAt: Date.parse('2026-11-30T00:00:00Z')
    }
  })
  recordObservedAgentStatusPaneIdentity(
    observed,
    {
      paneKey,
      connectionId: null,
      worktreeId: TEST_WORKTREE_ID,
      providerSession: { key: 'session_id', id: 'origin-session' },
      receivedAt: Date.parse('2026-11-30T00:00:00Z'),
      stateStartedAt: Date.parse('2026-11-30T00:00:00Z'),
      payload: { state: 'done', prompt: 'Origin probe', agentType: 'grok' }
    },
    runtime
  )
  const reveal = vi.fn(async (_worktreeId, options) => {
    expect(options.canFocusExistingSession()).toBe(true)
    return {
      tabId,
      identity: { tabId, leafId: HEADLESS_LEAF_ID, worktreeId: TEST_WORKTREE_ID, ptyId },
      windowFocused: true,
      paneFocused: true
    }
  })
  runtime.setNotifier({ ...createMobileCreateTestNotifier(vi.fn()), revealTerminalSession: reveal })
  return { runtime, terminal, reveal, ptyId, tabId, incarnationId }
}

describe('origin navigation through the shipped runtime adapter', () => {
  it.each([undefined, TEST_WORKTREE_PATH])(
    'selects a renderer-adopted handle with workspace %s',
    async (workspace) => {
      const { runtime, terminal, reveal, ptyId, tabId, incarnationId } = await makeOriginRuntime()
      await expect(
        runtime.switchOriginatingPane({ provider: 'grok', session: 'origin-session', workspace })
      ).resolves.toMatchObject({
        provider: 'grok',
        sessionId: 'origin-session',
        handle: terminal.handle,
        ptyId,
        tabId,
        leafId: HEADLESS_LEAF_ID,
        incarnationId,
        navigated: true
      })
      expect(reveal).toHaveBeenCalledTimes(1)
    }
  )

  it('refuses a different workspace before revealing the pane', async () => {
    const { runtime, reveal } = await makeOriginRuntime()
    await expect(
      runtime.switchOriginatingPane({
        provider: 'grok',
        session: 'origin-session',
        workspace: '/foreign/workspace'
      })
    ).rejects.toThrow('session_binding_unverifiable')
    expect(reveal).not.toHaveBeenCalled()
  })
})
