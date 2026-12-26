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
  type CloseAutomationRunTerminalHost,
  type CloseAutomationRunTerminalInput
} from '../../../automations/terminal-retirement/close-automation-run-terminal'
import { persistAutomationRunTerminalHistoryDurably } from '../../../automations/terminal-retirement/persist-automation-run-terminal-history-flush'
import { acceptedRetireExitedSurface } from '../../../automations/terminal-retirement/retire-exited-surface-receipt'
import { terminalLayoutContainsLeaf } from '../../../../shared/workspace-session/workspace-session-pane-ownership'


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
          ptyIdsToKill: options
            ? [pty.pty.ptyId]
            : this.getPtyIdsForExplicitTabClose(list, tabId),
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
    return observeAutomationRunTerminal(this.automationRunTerminalHost(), expected)
  }

  closeAutomationRunTerminal(
    input: Omit<CloseAutomationRunTerminalInput, 'persistHistory'> & {
      persistHistory?: CloseAutomationRunTerminalInput['persistHistory']
    }
  ) {
    const persistHistory =
      input.persistHistory ??
      ((history) => persistAutomationRunTerminalHistoryDurably(this.store, input.run, history))
    return closeAutomationRunTerminal(this.automationRunTerminalHost(), { ...input, persistHistory })
  }

  private automationRunTerminalHost(): CloseAutomationRunTerminalHost {
    return {
      getTerminalHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      getTerminalPtyIdForHandle: (handle) => this.getTerminalPtyIdForHandle(handle),
      getAgentStatusRowsForPane: (paneKey) => this.getAgentStatusRowsForPane(paneKey),
      getLivePtyForHandle: (handle) => {
        const live = this.getLivePtyForHandle(handle)
        return live
          ? {
              pty: {
                ptyId: live.pty.ptyId,
                worktreeId: live.pty.worktreeId,
                incarnationId: live.pty.incarnationId
              }
            }
          : null
      },
      hasHeldInput: (ptyId) =>
        Boolean(
          this.terminalRunFacts?.readHeldMailNoticeAt(ptyId) ||
            this.terminalRunFacts?.readUnattributedDraftSeenAt(ptyId)
        ),
      readExecutionHostId: (worktreeId) =>
        this.store?.getWorktreeMeta?.(worktreeId)?.hostId ?? null,
      subprocessState: (ptyId) => {
        const pty = this.ptysById.get(ptyId)
        const paneKey = pty ? this.paneOfPty(pty).paneKey : null
        if (!paneKey) {
          return 'unknown'
        }
        const rows = this.getAgentStatusRowsForPane(paneKey)
        const child = (row: object) =>
          'subagentObservation' in row &&
          (row.subagentObservation === 'live' || row.subagentObservation === 'unverifiable')
            ? row.subagentObservation
            : undefined
        if (
          rows.some(
            (row) =>
              child(row) === 'live' ||
              ('backgroundCommands' in row &&
                Array.isArray(row.backgroundCommands) &&
                row.backgroundCommands.length > 0)
          )
        ) {
          return 'live'
        }
        if (rows.some((row) => child(row) === 'unverifiable')) {
          return 'unknown'
        }
        return 'none'
      },
      stopAndWait: async (ptyId, opts) => {
        if (!this.ptyController?.stopAndWait) {
          return false
        }
        return this.ptyController.stopAndWait(ptyId, opts)
      },
      readTypedInputRevision: (ptyId) => this.terminalRunFacts?.readTypedInputRevision(ptyId) ?? 0,
      readCurrentRun: (runId, automationId) => {
        const run = this.store
          ?.listAutomationRuns?.(automationId)
          ?.find((entry: { id: string }) => entry.id === runId)
        return run ?? null
      },
      readStopProof: (ptyId) => {
        const verdict = this.getPtyLivenessVerdict(ptyId)
        if (!verdict) {
          return 'missing'
        }
        if (verdict.status === 'exited') {
          return 'exited'
        }
        if (verdict.status === 'live') {
          return 'live'
        }
        return 'unverifiable'
      },
      retireExitedSurface: async (expected) => {
        const parsed = parsePaneKey(expected.paneKey)
        if (!parsed || !expected.workspaceId || !expected.incarnationId) {
          return false
        }
        const store = this.store
        if (!store?.applyLayoutCommand) {
          return false
        }
        const holders = this.getWorkspaceSessionHostIdsForTab(
          expected.workspaceId,
          parsed.tabId
        )
        const reply = await store.applyLayoutCommand(
          {
            type: 'closePane',
            workspace: expected.workspaceId,
            tabId: parsed.tabId,
            leafId: parsed.leafId,
            expectedPtyId: expected.ptyId,
            expectedIncarnationId: expected.incarnationId
          },
          holders,
          { stopBeforeWrite: () => true }
        )
        const sessions = holders
          .map((hostId) => store.getWorkspaceSession?.(hostId))
          .filter((session): session is NonNullable<typeof session> => session != null)
        const originalLeafPresent =
          sessions.length === 0 ||
          sessions.some((session) =>
            terminalLayoutContainsLeaf(
              session.terminalLayoutsByTabId[parsed.tabId]?.root,
              parsed.leafId
            )
          )
        return acceptedRetireExitedSurface(reply, originalLeafPresent)
      }
    }
  }
}
