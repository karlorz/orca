import { describe, expect, it } from 'vitest'
import { HEADLESS_LEAF_ID } from './session-owner-runtime.test-fixture'
import { movePaneFirst } from '../layout/bind-first-pane.test-fixture'
import {
  INCARNATION_ID,
  LAUNCH_TOKEN,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  WORKTREE_ID,
  focusPathInternals,
  makeOwnerRuntime
} from '../../orca-runtime-focus-terminal-incarnation-fixtures.spec'

const DUP_PTY_ID = 'duplicate-pane-pty'
const DUP_INCARNATION_ID = '55555555-5555-4555-8555-eeeeeeeeeeee'
const REMAP_TAB_ID = 'remapped-tab'
const REMAP_LEAF_ID = '66666666-6666-4666-8666-ffffffffffff'
const REMAP_PANE_KEY = `${REMAP_TAB_ID}:${REMAP_LEAF_ID}`

describe('session owner membership via pane candidates', () => {
  it('denies owner when two connected PTYs share the paneKey', () => {
    const { runtime } = makeOwnerRuntime()
    runtime.registerPty(DUP_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: HEADLESS_LEAF_ID,
      incarnationId: DUP_INCARNATION_ID,
      agentLaunchAuthority: { launchToken: LAUNCH_TOKEN, launchAgent: 'grok' }
    })
    expect(runtime.getSessionTerminalOwner(PANE_KEY)).toBeNull()
  })

  it('returns the remaining connected PTY after a same-pane duplicate disconnects', () => {
    const { runtime } = makeOwnerRuntime()
    runtime.registerPty(DUP_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: HEADLESS_LEAF_ID,
      incarnationId: DUP_INCARNATION_ID,
      agentLaunchAuthority: { launchToken: LAUNCH_TOKEN, launchAgent: 'grok' }
    })
    focusPathInternals(runtime).ptysById.get(DUP_PTY_ID)!.connected = false
    expect(runtime.getSessionTerminalOwner(PANE_KEY)?.ptyId).toBe(PTY_ID)
  })

  it('follows a remapped paneKey written through registerPty', () => {
    const { runtime } = makeOwnerRuntime()
    movePaneFirst(runtime, TAB_ID, {
      ptyId: PTY_ID,
      worktreeId: WORKTREE_ID,
      tabId: REMAP_TAB_ID,
      leafId: REMAP_LEAF_ID,
      incarnationId: INCARNATION_ID
    })
    runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
      tabId: REMAP_TAB_ID,
      leafId: REMAP_LEAF_ID,
      incarnationId: INCARNATION_ID,
      agentLaunchAuthority: { launchToken: LAUNCH_TOKEN, launchAgent: 'grok' }
    })
    expect(runtime.getSessionTerminalOwner(PANE_KEY)).toBeNull()
    expect(runtime.getSessionTerminalOwner(REMAP_PANE_KEY)?.ptyId).toBe(PTY_ID)
  })
})
