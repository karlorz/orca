import { queueWorkspaceDelete } from '../../workspaces/lifecycle/workspace-lifecycle-commands'
import { getLocalWorktreeCatalogVersion } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { getExplicitWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  WorktreeGcRemove,
  WorktreeRemove
} from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { listLocalProcessCwds } from '../../../../shared/worktree-gc-process-cwd'
import { notShared, defineMethod, type RpcContext } from '../core'
import { resolvePairedCallerHostId } from './pairing/paired-caller-host-id'
import { waitsForWorktreeRemoval } from '../workspace-client-views/worktree-removal-marker-projection'
import type { z } from 'zod'

async function removeWorktreeFromRpc(
  params: z.infer<typeof WorktreeRemove> & Partial<z.infer<typeof WorktreeGcRemove>>,
  context: RpcContext
): Promise<Record<string, unknown>> {
  const { runtime } = context
  if (runtime.ownsRecipeWorkspaceRemoval?.(params)) {
    return runtime.removeRecipeWorkspace(params)
  }
  let resolvedHostId = resolvePairedCallerHostId(
    () => runtime.listRepos(),
    params.worktree,
    params.hostId
  )
  if (!resolvedHostId) {
    try {
      resolvedHostId = (await runtime.showManagedWorktree(params.worktree)).hostId
      if (!resolvedHostId) {
        throw new Error('worktree.rm could not resolve the workspace host')
      }
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'selector_not_found') {
        throw error
      }
    }
  }
  const explicitWorktreeId = getExplicitWorktreeIdSelector(params.worktree)
  const repoId = explicitWorktreeId ? splitWorktreeId(explicitWorktreeId)?.repoId : undefined
  const gcExaminedPath = params.gcExaminedPath
  const gcExaminedBranch = params.gcExaminedBranch
  const gcExaminedHead = params.gcExaminedHead
  const gcOptions = {
    force: params.force === true,
    runHooks: params.runHooks === true,
    allowUnverifiedPtyStop: params.allowUnverifiedPtyStop === true,
    allowFailedArchiveHook: params.allowFailedArchiveHook === true,
    ...(resolvedHostId ? { hostId: resolvedHostId } : {}),
    ...(gcExaminedPath && gcExaminedBranch && gcExaminedHead
      ? {
          gcAcceptance: {
            examined: {
              path: gcExaminedPath,
              branch: gcExaminedBranch,
              head: gcExaminedHead
            },
            readAttached: async () => {
              const listed = await runtime.listTerminals(undefined, undefined, {
                includeVisualLayouts: false
              })
              return listed.terminals.some(
                (terminal) =>
                  terminal.worktreePath === gcExaminedPath ||
                  (explicitWorktreeId !== null && terminal.worktreeId === explicitWorktreeId)
              )
            },
            readProcessCwds: listLocalProcessCwds
          }
        }
      : {})
  }
  const result = await queueWorkspaceDelete(
    runtime,
    params.worktree,
    resolvedHostId,
    params,
    () => runtime.resolveWorktreeRemovalTarget(params.worktree, resolvedHostId),
    (target, removal) => {
      const options = {
        ...removal,
        ...gcOptions,
        resolvedTarget: target,
        waitForBackgroundRemoval: waitsForWorktreeRemoval(context, params)
      }
      return params.approvedNestedWorktrees
        ? runtime.removeManagedWorktreeWithNested(
            `id:${target.id}`,
            params.approvedNestedWorktrees,
            options
          )
        : runtime.removeManagedWorktree(`id:${target.id}`, options)
    }
  )
  return {
    removed: result.removing !== true && result.replacementCheckoutAtPath !== true,
    ...result,
    ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
  }
}

export const WORKTREE_REMOVE_METHODS = [
  defineMethod({
    name: 'worktree.rm',
    ...notShared('workspace'),
    params: WorktreeRemove,
    handler: async (params, context) => removeWorktreeFromRpc(params, context)
  }),
  defineMethod({
    name: 'worktree.gcRm',
    ...notShared('workspace'),
    params: WorktreeGcRemove,
    handler: async (params, context) => removeWorktreeFromRpc(params, context)
  })
]
