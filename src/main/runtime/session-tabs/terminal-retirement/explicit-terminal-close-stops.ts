import type { WorktreePtyHostFence } from '../../workspaces/removal/worktree-pty-host-fence'
import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import type { TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  finishGuardedPtyStop,
  type TerminalGcCloseStopOptions
} from '../../rpc/methods/terminal/terminal-gc-close-stop-fence'
import { OrcaRuntimeWithOwnedTerminalClose } from '../explicit-terminal-close-owned'
import { NO_STOP, type OwedPtyIncarnations } from './explicit-terminal-close-pty-stops'
import {
  observeAutomationRunTerminal,
  type AutomationRunTerminalIdentity
} from '../../../automations/terminal-retirement/automation-run-terminal-observation'
import {
  closeAutomationRunTerminal,
  type CloseAutomationRunTerminalInput
} from '../../../automations/terminal-retirement/close-automation-run-terminal'
import { persistAutomationRunTerminalHistoryDurably } from '../../../automations/terminal-retirement/persist-automation-run-terminal-history-flush'
import {
  createAutomationRunTerminalHost,
  type AutomationRunTerminalRuntimeBindings
} from './automation-run-terminal-runtime-host'

export abstract class OrcaRuntimeWithStopExplicitlyClosedTabPtys extends OrcaRuntimeWithOwnedTerminalClose {
  protected abstract getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  protected abstract refreshPtyWorktreeRecordsFromController(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number
  ): Promise<Set<string> | null>
  protected abstract getLivePtyIdsForWorktree(
    worktreeId: string,
    list: 'host' | TeammateTabListKey | 'every',
    freshPtyIds?: ReadonlySet<string>,
    hostFence?: WorktreePtyHostFence
  ): Set<string>
  protected abstract getTerminalHandlesForPtyId(ptyId: string): string[]
  protected abstract getRecordedTerminalSleepHandles(
    ptyIds: Iterable<string>,
    terminalHandlesByPtyId: Readonly<Record<string, readonly string[]>>
  ): string[]
  protected abstract commitWorktreeTerminalSleepPtys(args: {
    worktreeId: string
    generation: number
    ptyIds: readonly string[]
    pendingPtyIds: Set<string>
    committedPtyIds: Set<string>
    terminalHandlesByPtyId: Readonly<Record<string, readonly string[]>>
  }): void

  async closeTerminal(
    handle: string,
    options?: TerminalGcCloseStopOptions
  ): Promise<RuntimeTerminalClose> {
    const pty = this.getLivePtyForHandle(handle)
    if (
      options?.expectedIncarnationId &&
      pty?.pty.incarnationId !== options.expectedIncarnationId
    ) {
      throw new Error('terminal_handle_stale')
    }
    // GC closes revalidate captured incarnations and idle state immediately before stopping.
    const finishStop = (ids: readonly string[], addressed: string, owed: OwedPtyIncarnations) => {
      return options
        ? finishGuardedPtyStop(
            {
              ptysById: this.ptysById,
              stopExplicitlyClosedTabPtys: (
                ids: readonly string[],
                addressed: string,
                incarnations?: OwedPtyIncarnations
              ) => this.stopExplicitlyClosedTabPtys(ids, addressed, incarnations)
            },
            handle,
            ids,
            addressed,
            owed,
            options
          )
        : this.stopExplicitlyClosedTabPtys(ids, addressed, owed)
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const mainClose = await this.closeMainOwnedTerminal(handle, false, options)
      if (mainClose) {
        this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
        return mainClose
      }
    }
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    if (pty) {
      const closeAuthority: RuntimePtyTabCloseAuthority = {
        handle,
        ptyId: pty.pty.ptyId,
        incarnationId: pty.pty.incarnationId,
        worktreeId: pty.pty.worktreeId
      }
      const ptyCloseAuthority = this.resolvePtyTabCloseSurfaceAuthority(closeAuthority)
      // Its tabs are its list's: a teammate's own workspace for theirs.
      const list = this.tabWorkspaceOf(pty.pty)
      const recorded = this.paneOfPty(pty.pty)
      const spawnSurface = recorded.tabId
        ? this.findMobileTerminalSurface(list, recorded.tabId)
        : null
      // Capture durable HUB identity before kill: PTY exit may immediately turn a ready SSH publication pending.
      const surface =
        ptyCloseAuthority?.surface ??
        (spawnSurface && this.getMobileTerminalLeafPtyIds(spawnSurface.tab).length === 0
          ? spawnSurface
          : null)
      const tabId = surface?.tab.parentTabId ?? recorded.tabId ?? pty.record.tabId
      const leafId = surface?.tab.leafId ?? parsePaneKey(recorded.paneKey ?? '')?.leafId
      const paneTarget = leafId ? { kind: 'pane' as const, tabId, leafId } : null
      // Without pane identity, a PTY cannot authorize closing any tab layout.
      const closesTab =
        paneTarget !== null && this.resolveTerminalCloseTarget(list, paneTarget) === 'last-pane'
      if (closesTab && surface && this.tabs.has(tabId) && this.notifier?.closeTerminalTab) {
        return this.closeHostTabAndStopPtys({
          handle,
          list,
          tabId,
          pty: pty.pty,
          // Automation close stops only the proven run-owned PTY; manual close still ends the tab's PTYs.
          ptyIdsToKill: options ? [pty.pty.ptyId] : this.getPtyIdsForExplicitTabClose(list, tabId),
          closeOptions: { localPtyTeardownOwnedExternally: true },
          stopOptions: options
        })
      }
      if (closesTab && surface && ptyCloseAuthority && !this.tabs.has(surface.tab.parentTabId)) {
        // The window can republish this tab during the close, which then goes through its relay.
        return this.closeHostTabAndStopPtys({
          handle,
          list,
          tabId,
          pty: pty.pty,
          ptyIdsToKill: [pty.pty.ptyId],
          closeOptions: {
            reason: 'user',
            localPtyTeardownOwnedExternally: true,
            expectedPtyCloseAuthority: closeAuthority
          },
          acceptStaleAuthority: true,
          stopOptions: options
        })
      }
      // Headless hosts have no renderer tab to close through the notifier.
      let owedForFallback: OwedPtyIncarnations | undefined
      if (
        closesTab &&
        !surface &&
        recorded.tabId &&
        this.tabs.has(tabId) &&
        this.notifier?.closeTerminalTab
      ) {
        const ptyIdsToKill = this.getPtyIdsForExplicitTabClose(list, tabId)
        const owed = this.captureOwedPtyStops(ptyIdsToKill)
        owedForFallback = owed
        let tabClosed = true
        try {
          await this.closeWindowTabStoppedByMain(tabId, list)
        } catch (error) {
          // The tab went away concurrently; fall through and close the PTY alone.
          if (!(error instanceof Error) || error.message !== 'tab_not_found') {
            return this.stopOwedPtysThenRethrow(
              error,
              { worktreeId: list, tabId },
              owed,
              pty.pty.ptyId,
              () => finishStop([...owed.keys()], pty.pty.ptyId, owed)
            )
          }
          tabClosed = false
        }
        if (tabClosed) {
          const stop = await finishStop(ptyIdsToKill, pty.pty.ptyId, owed)
          return this.describeTerminalClose(handle, tabId, pty.pty.ptyId, stop)
        }
      }
      const stop = await finishStop(
        [pty.pty.ptyId],
        pty.pty.ptyId,
        owedForFallback ?? this.captureOwedPtyStops([pty.pty.ptyId])
      )
      if (!closesTab) {
        // Commit this pane's removal explicitly; unconfirmed stop never authorizes closing live siblings.
        if (paneTarget) {
          await this.closeTerminalPane(list, paneTarget)
        }
      } else if (surface) {
        // Paired viewers retain ended streams until HUB removal; use durable host close instead of viewer-local exit handling.
        try {
          await this.closeHostTerminalTab(`id:${list}`, tabId, {
            localPtyTeardownOwnedExternally: true
          })
        } catch (error) {
          // The PTY is already dead; its exit may have retired the durable tab, but the renderer copy remains.
          if (
            !(error instanceof Error) ||
            (error.message !== 'workspace_session_unavailable' && error.message !== 'tab_not_found')
          ) {
            throw error
          }
          this.notifyRendererOfHeadlessTerminalClose(pty.pty, tabId)
        }
      } else {
        this.notifyRendererOfHeadlessTerminalClose(pty.pty, tabId)
      }
      return this.describeTerminalClose(handle, tabId, pty.pty.ptyId, stop)
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    const paneTarget = { kind: 'pane' as const, tabId: leaf.tabId, leafId: leaf.leafId }
    const hostClose = await this.closeOnOwningPairedHost(
      handle,
      leaf,
      'terminal.close',
      this.resolveTerminalCloseTarget(leaf.worktreeId, paneTarget) === 'last-pane'
    )
    if (hostClose && !hostClose.stillBound) {
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    const closesTab = this.resolveTerminalCloseTarget(leaf.worktreeId, paneTarget) === 'last-pane'
    if (closesTab) {
      if (!hostClose && leaf.ptyId) {
        return this.closeWindowTabAndStopItsPtys(handle, leaf, leaf.ptyId)
      }
      await this.closeWindowTabStoppedByMain(leaf.tabId, leaf.worktreeId)
      if (!this.notifier?.closeTerminalTab) {
        this.notifier?.closeTerminal(leaf.tabId, leaf.worktreeId)
      }
      return { handle, tabId: leaf.tabId, ptyKilled: false, ...hostClose?.close }
    }
    if (hostClose) {
      await this.closeTerminalPane(leaf.worktreeId, paneTarget)
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    const stop = leaf.ptyId
      ? await finishStop([leaf.ptyId], leaf.ptyId, this.captureOwedPtyStops([leaf.ptyId]))
      : NO_STOP
    await this.closeTerminalPane(leaf.worktreeId, paneTarget)
    return this.describeTerminalClose(handle, leaf.tabId, leaf.ptyId ?? null, stop)
  }

  async closeTerminalTab(handle: string): Promise<RuntimeTerminalClose> {
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const mainClose = await this.closeMainOwnedTerminal(handle, true)
      if (mainClose) {
        this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
        return mainClose
      }
    }
    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      const closeAuthority: RuntimePtyTabCloseAuthority = {
        handle,
        ptyId: pty.pty.ptyId,
        incarnationId: pty.pty.incarnationId,
        worktreeId: pty.pty.worktreeId
      }
      const tabId =
        this.resolvePtyTabCloseSurfaceAuthority(closeAuthority)?.surface.tab.parentTabId ??
        this.paneOfPty(pty.pty).tabId
      if (!tabId) {
        return this.closeTerminal(handle)
      }
      // Handle-addressed CLI/automation close is user intent under lifecycle-echo adjudication.
      const reported = await this.closeHostTabOrStopMissing(handle, pty.pty, tabId, closeAuthority)
      this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
      return reported
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    const hostClose = await this.closeOnOwningPairedHost(handle, leaf, 'terminal.closeTab', true)
    if (hostClose && !hostClose.stillBound) {
      return { handle, tabId: leaf.tabId, ...hostClose.close, closeMode: 'tab' }
    }
    const reported = await this.closeLeafTabOrStopMissingPty(handle, leaf, hostClose)
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    return reported
  }

  observeAutomationRunTerminal(expected: AutomationRunTerminalIdentity) {
    return observeAutomationRunTerminal(this.terminalHost(), expected)
  }

  closeAutomationRunTerminal(
    input: Omit<CloseAutomationRunTerminalInput, 'persistHistory'> & {
      persistHistory?: CloseAutomationRunTerminalInput['persistHistory']
    }
  ) {
    const persistHistory =
      input.persistHistory ??
      ((history) => persistAutomationRunTerminalHistoryDurably(this.store, input.run, history))
    return closeAutomationRunTerminal(this.terminalHost(), { ...input, persistHistory })
  }

  private terminalHost() {
    const bindings: AutomationRunTerminalRuntimeBindings = {
      getTerminalHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      getTerminalPtyIdForHandle: (handle) => this.getTerminalPtyIdForHandle(handle),
      getAgentStatusRowsForPane: (paneKey) => this.getAgentStatusRowsForPane(paneKey),
      getLivePtyForHandle: (handle) => {
        const live = this.getLivePtyForHandle(handle)
        if (!live) {
          return null
        }
        return {
          pty: {
            ptyId: live.pty.ptyId,
            worktreeId: live.pty.worktreeId,
            incarnationId: live.pty.incarnationId ?? null
          }
        }
      },
      terminalRunFacts: {
        readHeldMailNoticeAt: (ptyId) =>
          this.terminalRunFacts?.readHeldMailNoticeAt(ptyId) ?? null,
        readUnattributedDraftSeenAt: (ptyId) =>
          this.terminalRunFacts?.readUnattributedDraftSeenAt(ptyId) ?? null,
        readTypedInputRevision: (ptyId) =>
          this.terminalRunFacts?.readTypedInputRevision(ptyId) ?? 0
      },
      paneKeyForPtyId: (ptyId) => this.paneOfPty(this.ptysById.get(ptyId)).paneKey,
      ptyController: {
        stopAndWait: (ptyId, opts) =>
          this.ptyController?.stopAndWait?.(ptyId, opts) ?? Promise.resolve(false)
      },
      getPtyLivenessVerdict: (ptyId) => {
        const verdict = this.getPtyLivenessVerdict(ptyId)
        return verdict ? { status: verdict.status } : null
      },
      getWorkspaceSessionHostIdsForTab: (workspaceId, tabId) =>
        this.getWorkspaceSessionHostIdsForTab(workspaceId, tabId)
    }
    const store = this.store
    if (store) {
      bindings.store = store
    }
    return createAutomationRunTerminalHost(bindings)
  }
}
