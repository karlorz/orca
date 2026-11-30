import type { WorktreePaletteItem } from '../worktree-jump-palette-model'
import { getPaletteWorktreeIdentity } from '@/lib/workspace/search/palette-repo-resolution'
import { comparePaletteRankedItems } from '@/lib/workspace/search/palette/cmd-j-section-leadership'
export function rankPaletteWorktrees(items: WorktreePaletteItem[]): WorktreePaletteItem[] {
  const orderByIdentity = new Map(
    items.map((item, index) => [getPaletteWorktreeIdentity(item.worktree), index])
  )
  return items.sort((left, right) =>
    comparePaletteRankedItems(
      {
        rank: left.match.rank,
        order: orderByIdentity.get(getPaletteWorktreeIdentity(left.worktree)) ?? 0,
        identity: left.id,
        activity: left.match.activity
      },
      {
        rank: right.match.rank,
        order: orderByIdentity.get(getPaletteWorktreeIdentity(right.worktree)) ?? 0,
        identity: right.id,
        activity: right.match.activity
      }
    )
  )
}
