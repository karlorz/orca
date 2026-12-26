import { IMMEDIATE_KILL_REPLY_BUDGET_MS } from '../../../daemon/sessions/immediate-kill-reply-budget'
import { SSH_PROVIDER_UNREGISTERED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type {
  MobileSessionTabCloseOptions,
  MobileSessionTabCloseOutcome
} from '../../session-lifecycle/close/mobile-session-tab-close-outcome'
import { describeMobileSessionTabCloseRefusal } from '../../session-lifecycle/close/mobile-session-tab-close-refusal-message'
import {
  isSuccessor,
  NO_STOP,
  type ExplicitCloseStop,
  type OwedPtyIncarnations
} from './explicit-terminal-close-stop-describe'

const EXPLICIT_TERMINAL_CLOSE_STOP_TIMEOUT_MS = IMMEDIATE_KILL_REPLY_BUDGET_MS + 2_000

export type WorktreeTabsOwingPtyStopsContext = {
  getPtyIdsByTabForExplicitClose(worktreeId: string): Map<string, Iterable<string>>
  captureOwedPtyStops(ptyIds: Iterable<string>): OwedPtyIncarnations
  closeHostTerminalTab(
    worktreeSelector: string,
    tabId: string,
    options: Omit<MobileSessionTabCloseOptions, 'person'>
  ): Promise<MobileSessionTabCloseOutcome>
  stopExplicitlyClosedTabPtys(
    ptyIds: readonly string[],
    addressedPtyId: string,
    owedIncarnations?: OwedPtyIncarnations
  ): Promise<ExplicitCloseStop>
}

export type ExplicitCloseTabPtyStopsContext = {
  ptysById: { get(id: string): { incarnationId?: string | null } | undefined }
  ptyController?: {
    stopAndWait?(
      ptyId: string,
      opts: { deadlineMs: number; expectedIncarnationId?: string }
    ): Promise<boolean>
    kill(ptyId: string, opts: { expectedIncarnationId?: string }): boolean
  } | null
  markPtyStopRequested(ptyId: string): void
  markPtyLivenessUnverifiable(ptyId: string, reason: string): void
  getPtyLivenessVerdict(ptyId: string): { status: string; reason?: string } | null
}

export async function closeWorktreeTabsOwingPtyStopsWithContext(
  ctx: WorktreeTabsOwingPtyStopsContext,
  worktreeId: string,
  parentTabIds: readonly string[]
): Promise<number> {
  if (parentTabIds.length === 0) {
    return 0
  }
  const owed = new Map<string, PtyIncarnationId | null | undefined>()
  const ptyIdsByTab = ctx.getPtyIdsByTabForExplicitClose(worktreeId)
  for (const parentTabId of parentTabIds) {
    for (const [ptyId, incarnationId] of ctx.captureOwedPtyStops(
      ptyIdsByTab.get(parentTabId) ?? []
    )) {
      owed.set(ptyId, incarnationId)
    }
    try {
      const result = await ctx.closeHostTerminalTab(`id:${worktreeId}`, parentTabId, {
        reason: 'user',
        force: true,
        localPtyTeardownOwnedExternally: true
      })
      if (result.refused) {
        throw new Error(describeMobileSessionTabCloseRefusal(result.refusalReason))
      }
    } catch (error) {
      await ctx.stopExplicitlyClosedTabPtys([...owed.keys()], '', owed)
      throw error
    }
  }
  return parentTabIds.length
}

export async function stopExplicitlyClosedTabPtysWithContext(
  ctx: ExplicitCloseTabPtyStopsContext,
  ptyIds: readonly string[],
  addressedPtyId: string,
  owedIncarnations?: OwedPtyIncarnations
): Promise<ExplicitCloseStop> {
  let addressedPtyStop = NO_STOP
  const deadlineMs = Date.now() + EXPLICIT_TERMINAL_CLOSE_STOP_TIMEOUT_MS
  for (const ptyId of ptyIds) {
    const expectedIncarnationId = owedIncarnations?.has(ptyId)
      ? owedIncarnations.get(ptyId)
      : ctx.ptysById.get(ptyId)?.incarnationId
    if (isSuccessor(expectedIncarnationId, ctx.ptysById.get(ptyId)?.incarnationId)) {
      continue
    }
    ctx.markPtyStopRequested(ptyId)
    let stopped = false
    if (ctx.ptyController?.stopAndWait) {
      try {
        stopped = await ctx.ptyController.stopAndWait(ptyId, {
          deadlineMs,
          expectedIncarnationId: expectedIncarnationId ?? undefined
        })
      } catch (error) {
        ctx.markPtyLivenessUnverifiable(ptyId, errorMessage(error))
      }
      if (
        !stopped &&
        expectedIncarnationId &&
        ctx.ptysById.get(ptyId)?.incarnationId === expectedIncarnationId &&
        ctx.getPtyLivenessVerdict(ptyId)?.status === 'exited'
      ) {
        stopped = true
      }
      if (!stopped) {
        const verdict = ctx.getPtyLivenessVerdict(ptyId)
        const providerAlreadyRetiredPty =
          verdict?.status === 'unverifiable' &&
          verdict.reason === SSH_PROVIDER_UNREGISTERED_REASON
        const replaced = isSuccessor(expectedIncarnationId, ctx.ptysById.get(ptyId)?.incarnationId)
        if (!providerAlreadyRetiredPty && !replaced) {
          ctx.ptyController.kill(ptyId, {
            expectedIncarnationId: expectedIncarnationId ?? undefined
          })
          if (!verdict || verdict.status === 'live') {
            ctx.markPtyLivenessUnverifiable(
              ptyId,
              'a follow-up stop was issued but its outcome could not be verified'
            )
          }
        }
      }
    } else {
      stopped =
        ctx.ptyController?.kill(ptyId, {
          expectedIncarnationId: expectedIncarnationId ?? undefined
        }) ?? false
    }
    if (ptyId === addressedPtyId) {
      addressedPtyStop = { stopped }
    }
  }
  return addressedPtyStop
}
