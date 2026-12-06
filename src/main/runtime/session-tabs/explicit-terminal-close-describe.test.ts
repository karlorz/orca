import { describe, expect, it, vi } from 'vitest'
import {
  closeMainOwnedTerminalHandle,
  type ExplicitMainOwnedCloseRuntime
} from './explicit-terminal-close-describe'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import type * as MainTerminalSurfaces from '../terminal/surface/main-terminal-surfaces'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'

vi.mock('../terminal/surface/main-terminal-surfaces', async (importOriginal) => {
  const actual = await importOriginal<typeof MainTerminalSurfaces>()
  return {
    ...actual,
    startedMainTerminalSurfaces: vi.fn()
  }
})

const LAYOUT_APPLY_ACCEPTED: LayoutApplyReply = { ok: true, result: { refused: [] } }

function asStartedMainSurfacesForClosePath(surfaces: {
  republish: () => void
  ownsWorkspace: (worktreeId: string) => boolean
  findPaneForPty: (ptyId: string) => { worktreeId: string; tabId: string; leafId: string } | null
  panesOfTab: (tabId: string) => { leafId: string; ptyId: string | null }[]
}): NonNullable<ReturnType<typeof startedMainTerminalSurfaces>> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close-path double; closeMainOwnedPaneByHandle reads republish/ownsWorkspace/findPaneForPty/panesOfTab only.
  return surfaces as NonNullable<ReturnType<typeof startedMainTerminalSurfaces>>
}

describe('closeMainOwnedTerminalHandle incarnation fence', () => {
  it('refuses a replacement PTY incarnation that appears during layout apply', async () => {
    const ptys = new Map<string, { incarnationId: string; lastOutputAt: number | null }>([
      ['pty-a', { incarnationId: 'gen-1', lastOutputAt: null }]
    ])
    vi.mocked(startedMainTerminalSurfaces).mockReturnValue(
      asStartedMainSurfacesForClosePath({
        republish: () => undefined,
        ownsWorkspace: () => true,
        findPaneForPty: (ptyId: string) =>
          ptyId === 'pty-a' ? { worktreeId: 'wt-1', tabId: 'tab-1', leafId: 'leaf-1' } : null,
        panesOfTab: () => [{ leafId: 'leaf-1', ptyId: 'pty-a' }]
      })
    )
    const stopExplicitlyClosedTabPtys = vi.fn(async () => ({ stopped: true }))
    const runtime: ExplicitMainOwnedCloseRuntime = {
      ptysById: { get: (id: string) => ptys.get(id) },
      getLivePtyForHandle: () => ({ pty: { ptyId: 'pty-a', worktreeId: 'wt-1' } }),
      getLiveLeafForHandle: () => {
        throw new Error('must not read leaf when live pty exists')
      },
      getWorkspaceSessionForWorktree: () => undefined,
      applyLayoutCommand: async () => {
        ptys.set('pty-a', { incarnationId: 'gen-2', lastOutputAt: null })
        return LAYOUT_APPLY_ACCEPTED
      },
      stopExplicitlyClosedTabPtys,
      describeTerminalClose: () => ({ handle: 'term_1', tabId: 'tab-1', ptyKilled: true }),
      claudeAgentTeams: { removeTeamForLeaderHandle: () => undefined }
    }
    await expect(
      closeMainOwnedTerminalHandle({}, runtime, 'term_1', false)
    ).rejects.toThrow('terminal_handle_stale')
    expect(stopExplicitlyClosedTabPtys).not.toHaveBeenCalled()
  })
})
