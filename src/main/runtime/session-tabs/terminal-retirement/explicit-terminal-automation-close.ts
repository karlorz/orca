import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalGcCloseStopOptions } from '../../rpc/methods/terminal/terminal-gc-close-stop-fence'
import { OrcaRuntimeWithOwnedTerminalClose } from '../explicit-terminal-close-owned'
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

export abstract class OrcaRuntimeWithAutomationTerminalClose extends OrcaRuntimeWithOwnedTerminalClose {
  abstract closeTerminal(
    handle: string,
    options?: TerminalGcCloseStopOptions
  ): Promise<RuntimeTerminalClose>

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
        if (!verdict) {
          return null
        }
        return verdict.status === 'exited' && verdict.incarnationId !== undefined
          ? { status: verdict.status, incarnationId: verdict.incarnationId }
          : { status: verdict.status }
      },
      getLivePtyIncarnationForPtyId: (ptyId) => {
        const pty = this.ptysById.get(ptyId)
        if (!pty || pty.connected !== true) {
          return null
        }
        return pty.incarnationId ?? null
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
