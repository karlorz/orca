import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import { vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'

export const HEADLESS_LEAF_ID = '11111111-1111-4111-8111-111111111111'
export const TEST_WORKTREE_PATH = '/tmp/worktree-a'
export const TEST_WORKTREE_ID = `repo-1::${TEST_WORKTREE_PATH}`
const REPO = {
  id: 'repo-1',
  path: '/tmp/repo',
  displayName: 'repo',
  badgeColor: 'blue',
  addedAt: 1
}

export function makeWorkspaceSessionWithHeadlessTerminal(): WorkspaceSessionState {
  return withBoundPane(getDefaultWorkspaceSession(), {
    worktreeId: TEST_WORKTREE_ID,
    tabId: 'host-tab',
    leafId: HEADLESS_LEAF_ID,
    ptyId: 'persisted-pty'
  })
}

export function makeRuntimeStoreWithWorkspaceSession(initialSession: WorkspaceSessionState) {
  let session = initialSession
  const base = partialRuntimeStore({
    getRepos: () => [REPO],
    getRepo: (id) => (id === REPO.id ? REPO : undefined),
    getProjects: () => [],
    getWorkspaceSessionHostIds: () => ['local'],
    getWorkspaceSession: (hostId) =>
      !hostId || hostId === 'local' ? session : getDefaultWorkspaceSession(),
    setWorkspaceSession: (next, hostId) => {
      if (hostId && hostId !== 'local') {
        throw new Error('unexpected session host')
      }
      session = next
    },
    flushPendingOrThrowAsync: async () => {},
    applyLayoutCommand: async (command, hostIds = [], run = {}) => {
      const change = applyCommandToSession(
        resolveHostId(hostIds[0]),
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
        return { ok: false, code: 'pane_already_bound' }
      }
      session = change.session ?? session
      if (change.value.ok && change.effects) {
        run.onEffects?.(change.effects)
      }
      return change.value
    },
    persistPtyBinding: async (input) => {
      const pane = typeof input === 'function' ? input() : input
      if (!pane) {
        return false
      }
      session = withBoundPane(session, pane)
      return true
    }
  })
  const runtimeStore: RuntimeStore = withRuntimePaneAdmission(withDurableRuntimeStore(base))
  return { runtimeStore }
}

export function createMobileCreateTestNotifier(
  closeTerminal: RuntimeNotifier['closeTerminal']
): RuntimeNotifier {
  return {
    focusTerminal: vi.fn(),
    worktreesChanged: vi.fn(),
    reposChanged: vi.fn(),
    activateWorktree: vi.fn(),
    createTerminal: vi.fn(),
    revealTerminalSession: vi.fn(),
    splitTerminal: vi.fn(),
    renameTerminal: vi.fn(),
    closeTerminal,
    closeSessionTab: vi.fn(),
    terminalFitOverrideChanged: vi.fn(),
    terminalDriverChanged: vi.fn()
  }
}
