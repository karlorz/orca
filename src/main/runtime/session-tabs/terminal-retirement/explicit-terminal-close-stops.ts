import {
  gcCloseAfterAwaitVerdict,
  gcCloseRefuseError,
  type TerminalGcCloseStopOptions
} from '../../rpc/methods/terminal/terminal-gc-close-stop-fence'
import { matchesTerminalSurfaceCapture } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { WorktreePtyHostFence } from '../../workspaces/removal/worktree-pty-host-fence'
import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { NO_STOP } from './explicit-terminal-close-pty-stops'
import { OrcaRuntimeWithOwnedTerminalClose } from '../explicit-terminal-close-owned'

export {
  type ExplicitCloseStop,
  NO_STOP as EXPLICIT_CLOSE_NO_STOP
} from './explicit-terminal-close-pty-stops'

export abstract class OrcaRuntimeWithStopExplicitlyClosedTabPtys extends OrcaRuntimeWithOwnedTerminalClose {
  protected abstract getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  protected abstract refreshPtyWorktreeRecordsFromController(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number
  ): Promise<Set<string> | null>
  protected abstract getLivePtyIdsForWorktree(
    worktreeId: string,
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
    if (options?.originalPresentation) {
      const { leaf } = this.getLiveLeafForHandle(handle)
      const original = options.originalPresentation
      if (
        original.identity.worktreeId !== leaf.worktreeId ||
        original.identity.tabId !== leaf.tabId ||
        original.identity.leafId !== leaf.leafId ||
        !matchesTerminalSurfaceCapture(
          original,
          this.getWorkspaceSessionHostIdsForTab(leaf.worktreeId, leaf.tabId),
          (hostId) => this.store?.getWorkspaceSession?.(hostId)
        )
      ) {
        throw new Error('terminal_handle_stale')
      }
    }
    const finishStop = async (
      ids: readonly string[],
      addressed: string,
      owed?: import('./explicit-terminal-close-pty-stops').OwedPtyIncarnations
    ) => {
      const live = this.ptysById.get(addressed)
      const verdict = gcCloseAfterAwaitVerdict({
        expectedIncarnationId: options?.expectedIncarnationId ?? owed?.get(addressed) ?? undefined,
        liveIncarnationId: live?.incarnationId,
        lastOutputAt: live?.lastOutputAt,
        nowMs: Date.now(),
        gcIdleTermMin: options?.gcIdleTermMin,
        isCoord: options?.gcCoordHandle === handle
      })
      if (!verdict.ok) throw gcCloseRefuseError(verdict.why, options?.gcIdleTermMin)
      const stop = await this.stopExplicitlyClosedTabPtys(ids, addressed, owed)
      if (
        options?.expectedIncarnationId &&
        this.ptysById.get(addressed)?.incarnationId !== options.expectedIncarnationId
      ) {
        throw new Error('terminal_handle_stale')
      }
      return stop
    }
    const mainClose = await this.closeMainOwnedTerminal(handle, false, options)
    if (mainClose) {
      return mainClose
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
      const recorded = this.paneOfPty(pty.pty)
      const spawnSurface = recorded.tabId
        ? this.findMobileTerminalSurface(pty.pty.worktreeId, recorded.tabId)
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
        paneTarget !== null &&
        this.resolveTerminalCloseTarget(pty.pty.worktreeId, paneTarget) === 'last-pane'
      if (closesTab && surface && this.tabs.has(tabId) && this.notifier?.closeTerminalTab) {
        const ptyIdsToKill = this.getPtyIdsForExplicitTabClose(pty.pty.worktreeId, tabId)
        const owed = this.captureOwedPtyStops(ptyIdsToKill)
        try {
          await this.closeMobileSessionTab(`id:${pty.pty.worktreeId}`, tabId, {
            localPtyTeardownOwnedExternally: true
          })
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'workspace_session_unavailable') {
            return this.stopOwedPtysThenRethrow(
              error,
              { worktreeId: pty.pty.worktreeId, tabId },
              owed,
              pty.pty.ptyId
            )
          }
          this.notifyRendererOfHeadlessTerminalClose(tabId)
        }
        const stop = await finishStop(ptyIdsToKill, pty.pty.ptyId, owed)
        return this.describeTerminalClose(handle, tabId, pty.pty.ptyId, stop)
      }
      if (closesTab && surface && ptyCloseAuthority && !this.tabs.has(surface.tab.parentTabId)) {
        // The window can republish this tab during the close, which then goes through its relay.
        const owed = this.captureOwedPtyStops([pty.pty.ptyId])
        try {
          await this.closeMobileSessionTab(`id:${pty.pty.worktreeId}`, tabId, {
            reason: 'user',
            localPtyTeardownOwnedExternally: true,
            expectedPtyCloseAuthority: closeAuthority
          })
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'workspace_session_unavailable') {
            return this.stopOwedPtysThenRethrow(
              error,
              { worktreeId: pty.pty.worktreeId, tabId },
              owed,
              pty.pty.ptyId
            )
          }
          const stop = await finishStop([pty.pty.ptyId], pty.pty.ptyId, owed)
          this.notifyRendererOfHeadlessTerminalClose(tabId)
          return this.describeTerminalClose(handle, tabId, pty.pty.ptyId, stop)
        }
        const stop = await finishStop([pty.pty.ptyId], pty.pty.ptyId, owed)
        return this.describeTerminalClose(handle, tabId, pty.pty.ptyId, stop)
      }
      // Headless hosts have no renderer tab to close through the notifier.
      if (
        closesTab &&
        !surface &&
        recorded.tabId &&
        this.tabs.has(tabId) &&
        this.notifier?.closeTerminalTab
      ) {
        const ptyIdsToKill = this.getPtyIdsForExplicitTabClose(pty.pty.worktreeId, tabId)
        const owed = this.captureOwedPtyStops(ptyIdsToKill)
        let tabClosed = true
        try {
          await this.notifier.closeTerminalTab(tabId, { localPtyTeardownOwnedExternally: true })
        } catch (error) {
          // The tab went away concurrently; fall through and close the PTY alone.
          if (!(error instanceof Error) || error.message !== 'tab_not_found') {
            return this.stopOwedPtysThenRethrow(
              error,
              { worktreeId: pty.pty.worktreeId, tabId },
              owed,
              pty.pty.ptyId
            )
          }
          tabClosed = false
        }
        if (tabClosed) {
          const stop = await finishStop(ptyIdsToKill, pty.pty.ptyId, owed)
          return this.describeTerminalClose(handle, tabId, pty.pty.ptyId, stop)
        }
      }
      const stop = await finishStop([pty.pty.ptyId], pty.pty.ptyId)
      if (!closesTab) {
        // Commit this pane's removal explicitly; unconfirmed stop never authorizes closing live siblings.
        if (paneTarget) {
          await this.closeTerminalPane(pty.pty.worktreeId, paneTarget)
        }
      } else if (surface) {
        // Paired viewers retain ended streams until HUB removal; use durable host close instead of viewer-local exit handling.
        try {
          await this.closeMobileSessionTab(`id:${pty.pty.worktreeId}`, tabId, {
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
          this.notifyRendererOfHeadlessTerminalClose(tabId)
        }
      } else {
        this.notifyRendererOfHeadlessTerminalClose(tabId)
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
    const ptyIdsToKill = closesTab
      ? this.getPtyIdsForExplicitTabClose(leaf.worktreeId, leaf.tabId)
      : leaf.ptyId
        ? [leaf.ptyId]
        : []
    const owed = this.captureOwedPtyStops(ptyIdsToKill)
    if (closesTab && this.notifier?.closeTerminalTab) {
      try {
        await this.notifier.closeTerminalTab(leaf.tabId, { localPtyTeardownOwnedExternally: true })
      } catch (error) {
        if (hostClose || !leaf.ptyId) {
          throw error
        }
        return this.stopOwedPtysThenRethrow(error, leaf, owed, leaf.ptyId)
      }
    }
    if (hostClose) {
      if (!closesTab) {
        await this.closeTerminalPane(leaf.worktreeId, paneTarget)
      } else if (!this.notifier?.closeTerminalTab) {
        this.notifier?.closeTerminal(leaf.tabId)
      }
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    const stop = leaf.ptyId ? await finishStop(ptyIdsToKill, leaf.ptyId, owed) : NO_STOP
    if (!closesTab) {
      await this.closeTerminalPane(leaf.worktreeId, paneTarget)
    } else if (!this.notifier?.closeTerminalTab) {
      this.notifier?.closeTerminal(leaf.tabId)
    }
    return this.describeTerminalClose(handle, leaf.tabId, leaf.ptyId ?? null, stop)
  }

  async closeTerminalTab(handle: string): Promise<RuntimeTerminalClose> {
    const mainClose = await this.closeMainOwnedTerminal(handle, true)
    if (mainClose) {
      return mainClose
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
      await this.closeMobileSessionTab(`id:${pty.pty.worktreeId}`, tabId, {
        reason: 'user',
        expectedPtyCloseAuthority: closeAuthority
      })
      this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
      return { handle, tabId, closeMode: 'tab', ptyKilled: false }
    }
    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    const hostClose = await this.closeOnOwningPairedHost(handle, leaf, 'terminal.closeTab', true)
    if (hostClose && !hostClose.stillBound) {
      return { handle, tabId: leaf.tabId, ...hostClose.close, closeMode: 'tab' }
    }
    await this.closeMobileSessionTab(`id:${leaf.worktreeId}`, leaf.tabId, { reason: 'user' })
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    return { handle, tabId: leaf.tabId, ptyKilled: false, ...hostClose?.close, closeMode: 'tab' }
  }
}
