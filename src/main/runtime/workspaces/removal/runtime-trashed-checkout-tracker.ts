import { removeMissingWorktreeRegistration } from '../../../git/worktrees/removal/worktree-removal'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

/** Drops a missing checkout's Git registration; the directory is already gone, so a failure changes nothing. */
export async function dropMissingRegistration(
  repoPath: string,
  worktreePath: string,
  localOptions: LocalProjectWorktreeGitOptions
): Promise<void> {
  await removeMissingWorktreeRegistration(repoPath, worktreePath, localOptions).catch(() => {})
}
