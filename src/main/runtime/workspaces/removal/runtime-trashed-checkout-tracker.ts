import { isCheckoutRegisteredOrUnknown } from '../../../workspaces/removal/worktree-removal-leftover'
import { removeMissingWorktreeRegistration } from '../../../git/worktrees/removal/worktree-removal'
import { recordWorktreeTrashPath } from '../../../workspaces/removal/worktree-removal-table'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

/** Records a checkout moved to trash and reports whether a registered checkout has since replaced it. */
export function trackTrashedCheckout(args: {
  worktreeId: string
  repoPath: string
  worktreePath: string
  localOptions: LocalProjectWorktreeGitOptions
  signal?: AbortSignal
}): {
  onTrashed: (trashPath: string) => ReturnType<typeof recordWorktreeTrashPath>
  checkReplacedAfterTrash: () => Promise<boolean>
} {
  let trashed = false
  return {
    onTrashed: (trashPath) => {
      trashed = true
      return recordWorktreeTrashPath(args.worktreeId, trashPath)
    },
    checkReplacedAfterTrash: () =>
      trashed
        ? isCheckoutRegisteredOrUnknown(
            { repoPath: args.repoPath, worktreePath: args.worktreePath },
            { ...args.localOptions, signal: args.signal }
          )
        : Promise.resolve(false)
  }
}

/** Drops a missing checkout's Git registration; the directory is already gone, so a failure changes nothing. */
export async function dropMissingRegistration(
  repoPath: string,
  worktreePath: string,
  localOptions: LocalProjectWorktreeGitOptions
): Promise<void> {
  await removeMissingWorktreeRegistration(repoPath, worktreePath, localOptions).catch(() => {})
}
