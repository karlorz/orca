import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'

export function worktreeRemovedLifecycleEvent(
  removalTarget: { id: string; path: string },
  fenceHostId: ExecutionHostId | undefined,
  store: RuntimeStore
) {
  return {
    kind: 'removed' as const,
    worktreeId: removalTarget.id,
    path: removalTarget.path,
    ...worktreeHostIdentity(store, removalTarget.id, fenceHostId)
  }
}
