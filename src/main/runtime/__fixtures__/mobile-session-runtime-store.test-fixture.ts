import { afterEach, beforeEach, vi } from 'vitest'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../construction/test-context/runtime-durable-store-fixture'
import {
  announceSessionWrites,
  forgetInstalledPaneSession
} from '../terminal/layout/profile-session-store.test-fixture'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { applyCommandToSession } from '../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { resolveHostId } from '../../persistence/loading-store/workspace-sessions/session-host-partitions'
import type { Store } from '../../persistence/loading-store/store'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { TerminalLayoutSnapshot } from '../../../shared/workspace-layout/terminal-tab-types'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
export { makeDeferred } from './orca-runtime-terminal-close-continuity-state-fixture'
export const HEADLESS_LEAF_ID = '11111111-1111-4111-8111-111111111111'
const TEST_REPO_ID = 'repo-1'
const TEST_REPO_PATH = '/tmp/repo'
export const TEST_WORKTREE_PATH = '/tmp/worktree-a'
export const TEST_WORKTREE_ID = `${TEST_REPO_ID}::${TEST_WORKTREE_PATH}`
export const store = {
  getRepo: (id: string) => store.getRepos().find((repo) => repo.id === id),
  getRepos: () => [
    {
      id: TEST_REPO_ID,
      path: TEST_REPO_PATH,
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 1
    }
  ],
  addRetiredWorktreeName: () => {},
  getRetiredWorktreeNameRegistry: () => ({ exhaustedTiers: 0, names: [] }),
  mergeRetiredWorktreeNames: () => false,
  addRepo: () => {},
  updateRepo: ({ id }: { id: string }, updates: Record<string, unknown>) =>
    ({
      ...store.getRepo(id),
      ...updates
    }) as never,
  getAllWorktreeMeta: () => ({
    [TEST_WORKTREE_ID]: {
      displayName: 'foo',
      comment: '',
      linkedIssue: 123,
      linkedPR: null,
      linkedLinearIssue: null,
      linkedGitLabMR: null,
      linkedGitLabIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
  }),
  getWorktreeMeta: (worktreeId: string) => store.getAllWorktreeMeta()[worktreeId],
  setWorktreeMeta: (_target: HostWorktreeTarget, meta: Record<string, unknown>) =>
    ({
      ...store.getAllWorktreeMeta()[TEST_WORKTREE_ID],
      ...meta
    }) as never,
  setWorktreeMetaBatch: () => [],
  removeWorktreeMeta: () => {},
  getSparsePresets: () => [],
  saveSparsePreset: (preset: unknown) => preset as never,
  getGitHubCache: () => undefined as never,
  getSettings: () => ({
    workspaceDir: '/tmp/workspaces',
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: 'none',
    branchPrefixCustom: ''
  }),
  getProjects: () => []
}

export function makeHeadlessTerminalLayout(
  ptyIdsByLeafId: Record<string, string | undefined>
): TerminalLayoutSnapshot {
  const leafIds = Object.keys(ptyIdsByLeafId)
  const firstLeafId = leafIds[0] ?? HEADLESS_LEAF_ID
  return {
    root:
      leafIds.length > 1
        ? {
            type: 'split',
            direction: 'vertical',
            first: { type: 'leaf', leafId: leafIds[0]! },
            second: { type: 'leaf', leafId: leafIds[1]! }
          }
        : { type: 'leaf', leafId: firstLeafId },
    activeLeafId: firstLeafId,
    expandedLeafId: null,
    ptyIdsByLeafId: Object.fromEntries(
      Object.entries(ptyIdsByLeafId).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
  }
}

export function makeRuntimeStoreWithWorkspaceSession(
  initialSession: WorkspaceSessionState,
  // Session fixtures must answer only their host partition so hardcoded host ids fail.
  ownerHostId = 'local'
): {
  runtimeStore: typeof store & {
    admitTerminalPane: ReturnType<typeof withRuntimePaneAdmission>['admitTerminalPane']
    getWorkspaceSession: (hostId?: string) => WorkspaceSessionState
    setWorkspaceSession: ReturnType<typeof vi.fn<Store['setWorkspaceSession']>>
    flushOrThrow: ReturnType<typeof vi.fn<() => void>>
    persistPtyBinding: ReturnType<typeof vi.fn<Store['persistPtyBinding']>>
  }
  getSession: () => WorkspaceSessionState
  setSession: (next: WorkspaceSessionState) => void
} {
  let session = initialSession
  const setSession = (next: WorkspaceSessionState): void => {
    session = next
  }
  const runtimeStore = withRuntimePaneAdmission(
    withDurableRuntimeStore({
      ...store,
      getWorkspaceSession: (hostId?: string) =>
        hostId === undefined || hostId === ownerHostId ? session : getDefaultWorkspaceSession(),
      setWorkspaceSession: vi.fn(setSession),
      getWorkspaceSessionHostIds: () => [ownerHostId],
      applyLayoutCommand: vi.fn(
        async (
          command: LayoutCommand,
          hostIds?: readonly string[],
          run: NonNullable<Parameters<Store['applyLayoutCommand']>[2]> = {}
        ) => {
          const change = applyCommandToSession(
            resolveHostId(hostIds?.[0] ?? ownerHostId),
            session,
            command,
            undefined,
            run.live
          )
          if (
            change.value.ok &&
            change.effects?.stopPtyIds.length &&
            run.stopBeforeWrite?.(change.effects.stopPtyIds) === false
          ) {
            return { ok: false, code: 'pane_already_bound' } as const
          }
          session = change.session ?? session
          if (change.value.ok && change.effects) {
            run.onEffects?.(change.effects)
          }
          return change.value
        }
      ),
      // Match durable headless-close persistence even in this in-memory store.
      flushOrThrow: vi.fn(),
      persistPtyBinding: vi.fn<Store['persistPtyBinding']>(async (input) => {
        const args = typeof input === 'function' ? input() : input
        if (!args) {
          return false
        }
        const tabs = session.tabsByWorktree[args.worktreeId] ?? []
        session = {
          ...session,
          tabsByWorktree: {
            ...session.tabsByWorktree,
            [args.worktreeId]: tabs.map((tab) =>
              tab.id === args.tabId ? { ...tab, ptyId: args.ptyId } : tab
            )
          },
          terminalLayoutsByTabId: {
            ...session.terminalLayoutsByTabId,
            [args.tabId]: {
              ...(session.terminalLayoutsByTabId[args.tabId] ?? {
                root: { type: 'leaf', leafId: args.leafId },
                activeLeafId: args.leafId,
                expandedLeafId: null
              }),
              ptyIdsByLeafId: {
                ...session.terminalLayoutsByTabId[args.tabId]?.ptyIdsByLeafId,
                [args.leafId]: args.ptyId
              }
            }
          }
        }
        return true
      })
    })
  )
  return { runtimeStore, getSession: () => session, setSession }
}

export function makeWorkspaceSessionWithHeadlessTerminal(
  overrides: Partial<WorkspaceSessionState> = {}
): WorkspaceSessionState {
  const layout = makeHeadlessTerminalLayout({ [HEADLESS_LEAF_ID]: 'persisted-pty' })
  return {
    ...getDefaultWorkspaceSession(),
    activeRepoId: TEST_REPO_ID,
    activeWorktreeId: TEST_WORKTREE_ID,
    activeTabId: 'host-tab',
    activeTabIdByWorktree: { [TEST_WORKTREE_ID]: 'host-tab' },
    tabsByWorktree: {
      [TEST_WORKTREE_ID]: [
        {
          id: 'host-tab',
          ptyId: 'persisted-pty',
          worktreeId: TEST_WORKTREE_ID,
          title: 'Persisted Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: { 'host-tab': layout },
    ...overrides
  }
}

beforeEach(() => announceSessionWrites(store))
afterEach(() => forgetInstalledPaneSession(store))
