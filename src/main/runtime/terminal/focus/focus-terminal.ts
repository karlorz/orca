import {
  OrcaRuntimeWithGuardedPtyReveal,
  type FocusTerminalOptions
} from '../../orca-runtime-guarded-pty-reveal'
import type { RuntimeTerminalFocus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  RuntimeTerminalReveal,
  TerminalPaneRevealTarget
} from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { mainSurfacesPtysForPane } from '../surface/main-terminal-surfaces'
import type { PtyPaneOf } from '../surface/pty-pane-query'
import type { OrcaRuntimeWithBuildPtyTerminalSummary as PtyTerminalSummaryMethods } from '../query/pty-terminal-summary'
import type {
  GrokSessionBinding,
  GrokSessionTerminalOwner
} from '../../../../shared/grok-session-binding'

export abstract class OrcaRuntimeWithFocusTerminal extends OrcaRuntimeWithGuardedPtyReveal {
  protected abstract getPtyManualTitle(
    ...args: Parameters<PtyTerminalSummaryMethods['getPtyManualTitle']>
  ): ReturnType<PtyTerminalSummaryMethods['getPtyManualTitle']>

  getSessionTerminalOwner(paneKey: string): GrokSessionTerminalOwner | null {
    const parsed = parsePaneKey(paneKey)
    if (!parsed) {
      return null
    }
    // Main-owned records no longer copy paneKey onto the PTY; membership is the candidate
    // index (claimed at register) falling back to the live main-surface binding.
    const indexed = this.terminalIdentity.paneCandidates.ptysForPane(paneKey)
    const fromLayout = indexed.length > 0 ? indexed : (mainSurfacesPtysForPane(this, paneKey) ?? [])
    const matches = fromLayout.flatMap((id) => {
      const pty = this.ptysById.get(id)
      return pty && pty.connected ? [pty] : []
    })
    if (matches.length !== 1) {
      return null
    }
    const pty = matches[0]
    if (
      pty.connectionId !== null ||
      pty.isWsl === true ||
      !pty.incarnationId ||
      !pty.launchToken ||
      pty.launchIncarnationId !== pty.incarnationId
    ) {
      return null
    }
    return {
      runtimeId: this.runtimeId,
      executionHostId: 'local',
      handle: this.issuePtyHandle(pty),
      ptyId: pty.ptyId,
      incarnationId: pty.incarnationId,
      paneKey,
      tabId: parsed.tabId,
      leafId: parsed.leafId,
      worktreeId: pty.worktreeId,
      launchToken: pty.launchToken
    }
  }

  async revealSessionTerminal(
    binding: GrokSessionBinding,
    verifySession: () => boolean,
    options: { activateHostWindow?: boolean } = {}
  ) {
    const live = this.getSessionTerminalOwner(binding.paneKey)
    if (
      !live ||
      live.handle !== binding.handle ||
      live.incarnationId !== binding.incarnationId ||
      live.runtimeId !== binding.runtimeId ||
      live.ptyId !== binding.ptyId ||
      live.tabId !== binding.tabId ||
      live.leafId !== binding.leafId ||
      live.worktreeId !== binding.worktreeId ||
      !this.notifier?.revealTerminalSession
    ) {
      throw new Error('session_binding_unverifiable')
    }
    const receipt = await this.focusTerminal(binding.handle, {
      expectedIncarnationId: binding.incarnationId,
      existingSessionOnly: true,
      verifySession,
      activateHostWindow: options.activateHostWindow === true,
      flashFocusedPane: true
    })
    const current = this.getSessionTerminalOwner(binding.paneKey)
    if (
      !current ||
      current.runtimeId !== binding.runtimeId ||
      current.handle !== binding.handle ||
      current.ptyId !== binding.ptyId ||
      current.incarnationId !== binding.incarnationId ||
      current.tabId !== binding.tabId ||
      current.leafId !== binding.leafId ||
      current.worktreeId !== binding.worktreeId ||
      receipt.navigated !== true ||
      !receipt.identity
    ) {
      throw new Error('session_navigation_unverifiable')
    }
    return receipt
  }

  async focusTerminal(
    handle: string,
    options: FocusTerminalOptions = {}
  ): Promise<RuntimeTerminalFocus> {
    const navigateHost = options.navigateHost !== false
    const liveLeafIdentity = (): RuntimeTerminalFocus => {
      this.assertGraphReady()
      const { leaf: current } = this.getLiveLeafForHandle(handle)
      return {
        handle,
        tabId: current.tabId,
        worktreeId: current.worktreeId,
        navigated: false
      }
    }

    if (this.retainedHandleIdentityIsInconsistent(handle)) {
      throw new Error('terminal_handle_stale')
    }

    const resolveRetained = () => this.getLivePtyForRetainedHandle(handle)
    if (resolveRetained()) {
      return this.focusLivePtyTerminal(handle, resolveRetained, options)
    }

    const record = this.handles.get(handle)
    if (options.existingSessionOnly && record && !record.tabId.startsWith('pty:')) {
      throw new Error('terminal_handle_stale')
    }

    const resolveOwned = () => this.getLivePtyForHandle(handle)
    const owned = resolveOwned()
    if (owned) {
      if (!owned.pty.connected) {
        throw new Error('terminal_exited')
      }
      return this.focusLivePtyTerminal(handle, resolveOwned, options)
    }

    this.assertGraphReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!navigateHost) {
      return {
        handle,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        navigated: false
      }
    }
    if (!this.notifier?.focusTerminal) {
      return {
        handle,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        navigated: false
      }
    }
    return this.terminalFocusNavigationCoalescer.run({
      key: handle,
      resolveSuperseded: (completed) =>
        completed ? { ...completed, navigated: false } : liveLeafIdentity(),
      run: async (ctx) => {
        this.assertGraphReady()
        const { leaf: liveLeaf } = this.getLiveLeafForHandle(handle)
        if (!ctx.isCurrent()) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        const notifier = this.notifier
        if (!notifier?.focusTerminal) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        // Only a send the window took counts; a refused one, or a notifier that reports nothing,
        // is not a navigation, as with activateWorktree.
        const sent = notifier.focusTerminal(liveLeaf.tabId, liveLeaf.worktreeId, liveLeaf.leafId)
        if (sent !== true || !ctx.isCurrent() || this.notifier !== notifier) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        return {
          handle,
          tabId: liveLeaf.tabId,
          worktreeId: liveLeaf.worktreeId,
          navigated: true
        }
      }
    })
  }

  async revealTerminalPane(target: TerminalPaneRevealTarget): Promise<RuntimeTerminalReveal> {
    const notifier = this.notifier
    if (!notifier?.revealTerminalPane) {
      throw new Error('renderer_unavailable')
    }
    return { ...target, navigated: await notifier.revealTerminalPane(target) }
  }

  protected getPtyIdsForExplicitTabClose(worktreeId: string, tabId: string): string[] {
    return [...(this.getPtyIdsByTabForExplicitClose(worktreeId, tabId).get(tabId) ?? [])]
  }

  /** One pass over PTYs and leaves; `onlyTabId` keeps a single-tab close from grouping the rest. */
  protected getPtyIdsByTabForExplicitClose(
    worktreeId: string,
    onlyTabId?: string
  ): Map<string, Set<string>> {
    const byTab = new Map<string, Set<string>>()
    const add = (tabId: string | null | undefined, ptyId: string): void => {
      if (!tabId || (onlyTabId !== undefined && tabId !== onlyTabId)) {
        return
      }
      const ptyIds = byTab.get(tabId) ?? new Set<string>()
      ptyIds.add(ptyId)
      byTab.set(tabId, ptyIds)
    }
    // One lookup captured on first use: per-PTY `paneOfPty` would scan every main leaf for each PTY.
    let paneOf: PtyPaneOf | undefined
    for (const pty of this.ptysById.values()) {
      if (pty.connected && this.tabWorkspaceOf(pty) === worktreeId) {
        paneOf ??= this.captureTerminalPaneReader()
        add(paneOf(pty).tabId, pty.ptyId)
      }
    }
    for (const leaf of this.leaves.values()) {
      if (leaf.worktreeId === worktreeId && leaf.ptyId) {
        add(leaf.tabId, leaf.ptyId)
      }
    }
    return byTab
  }
}
