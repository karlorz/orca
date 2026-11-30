import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'

import type { HostAuthority } from '../../../../../shared/execution-host/host-authority'
import type { WorktreeOperationRouteState } from './worktree-operation-route'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

export function isUnprovenServerSshRoute(
  state: Pick<WorktreeOperationRouteState, 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  workspaceId: string,
  owner: HostAuthority
): boolean {
  const { endpoint, at } = owner
  if (
    endpoint.kind !== 'environment' ||
    at === 'local' ||
    parseWorkspaceKey(workspaceId)?.type === 'folder'
  ) {
    return false
  }
  return !someWorktreeCopy(
    state,
    workspaceId,
    (row) =>
      parseExecutionHostId(row.hostId)?.id === at &&
      row.runtimeOwnerEnvironmentId?.trim() === endpoint.environmentId
  )
}

export type WorktreeCopy = { hostId?: string; runtimeOwnerEnvironmentId?: string }

export function someWorktreeCopy(
  state: Pick<WorktreeOperationRouteState, 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  worktreeId: string,
  matches: (row: WorktreeCopy) => boolean
): boolean {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const copyMatches = (row: WorktreeCopy & { id: string }) => row.id === worktreeId && matches(row)
  return Boolean(
    selectWorktreesByRepo(state)?.[repoId]?.some(copyMatches) ||
    selectDetectedWorktreesByRepo(state)?.[repoId]?.worktrees.some(copyMatches)
  )
}
