import { rankPaletteWorktrees } from './worktree-jump-palette-ranked-worktrees'
import { orderRecentPaletteWorktrees } from '../../worktree-jump-palette-recent-worktree-order'
import { getPaletteWorktreeIdentity } from '@/lib/workspace/search/palette-repo-resolution'
import type { OpenTabPaletteItem, WorktreePaletteItem } from '../worktree-jump-palette-model'
import { encodePaletteIdentity } from '../../../../../shared/palette-match/palette-ranking'
import type { WorktreeJumpPaletteOpenTabsInput } from './worktree-jump-palette-open-tabs-input'

export function buildWorktreeJumpPaletteWorktreeItems(args: {
  worktreeMatches: WorktreeJumpPaletteOpenTabsInput['worktreeMatches']
  resolveWorktree: WorktreeJumpPaletteOpenTabsInput['resolveWorktree']
  hidesPaletteWorkspace: WorktreeJumpPaletteOpenTabsInput['hidesPaletteWorkspace']
  hasQuery: boolean
  openTabItems: OpenTabPaletteItem[]
  lastVisitedAtByWorktreeId: WorktreeJumpPaletteOpenTabsInput['lastVisitedAtByWorktreeId']
  paletteSearchContext: WorktreeJumpPaletteOpenTabsInput['paletteSearchContext']
}): WorktreePaletteItem[] {
  const items = args.worktreeMatches
    .map((match) => {
      const worktree = args.resolveWorktree(match.worktreeId, match.worktreeHostId)
      return worktree
        ? {
            id: encodePaletteIdentity(['worktree', getPaletteWorktreeIdentity(worktree)]),
            type: 'worktree' as const,
            match,
            worktree
          }
        : null
    })
    .filter(
      (item): item is WorktreePaletteItem =>
        item !== null && !args.hidesPaletteWorkspace?.(item.worktree)
    )
  if (!args.hasQuery) {
    return orderRecentPaletteWorktrees({
      items,
      openTabItems: args.openTabItems,
      resolveWorktree: args.resolveWorktree,
      lastVisitedAtByWorktreeId: args.lastVisitedAtByWorktreeId,
      context: args.paletteSearchContext
    })
  }
  return rankPaletteWorktrees(items)
}
