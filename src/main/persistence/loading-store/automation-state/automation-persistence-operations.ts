import { getWorktreePathBasenameFromId } from '../../../../shared/worktree/id'
import { normalizeAutomationRunWorkspaceDisplayName } from '../../scheduling-automations/automation-context-migration'
import type { AutomationDefinitionOperations } from '../../scheduling-automations/automation-definition-operations'
import type { AutomationRunOperations } from '../../scheduling-automations/automation-run-operations'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'
import type { ProfilePreferences } from '../profile-preferences/profile-preferences'

export type AutomationPersistenceOperationsContext = {
  runtime: Pick<
    StoreRuntimeState,
    | 'automationListProjectionCache'
    | 'automationRunsChanges'
    | 'dirtyProfileStateDomains'
    | 'state'
    | 'storageAuthority'
  >
  flushBarriers: WriteFlushBarrierOperations
  preferences: ProfilePreferences
}

export function buildAutomationDefinitionOperations(
  ctx: AutomationPersistenceOperationsContext,
  flush: () => void
): AutomationDefinitionOperations {
  return {
    state: ctx.runtime.state,
    storageAuthority: ctx.runtime.storageAuthority,
    flush,
    recordCreated: () => ctx.preferences.recordFeatureInteraction('automation-created'),
    recordAutomationRunsDelta: (delta, prev, next) =>
      ctx.runtime.automationRunsChanges.recordDeltaOrReplace(
        delta,
        prev,
        next,
        ctx.runtime.dirtyProfileStateDomains
      )
  }
}

export function buildAutomationRunOperations(
  ctx: AutomationPersistenceOperationsContext
): AutomationRunOperations {
  return {
    state: ctx.runtime.state,
    flush: (options) => {
      const dirty = ctx.runtime.dirtyProfileStateDomains
      if (options?.touchedAutomations !== false) {
        dirty?.add('automations')
      }
      dirty?.add('automationRuns')
      ctx.flushBarriers.flushTracked()
    },
    recordAutomationRunsDelta: (delta, prev, next) =>
      ctx.runtime.automationRunsChanges.recordDeltaOrReplace(delta, prev, next),
    recordManualRun: () => ctx.preferences.recordFeatureInteraction('automation-run'),
    getWorkspaceDisplayName: (workspaceId) =>
      resolveAutomationRunWorkspaceDisplayName(ctx, workspaceId)
  }
}

export function resolveAutomationRunWorkspaceDisplayName(
  ctx: AutomationPersistenceOperationsContext,
  workspaceId: string | null | undefined
): string | null {
  if (!workspaceId) {
    return null
  }
  return normalizeAutomationRunWorkspaceDisplayName(
    ctx.runtime.state.worktreeMeta[workspaceId]?.displayName ??
      getWorktreePathBasenameFromId(workspaceId)
  )
}
