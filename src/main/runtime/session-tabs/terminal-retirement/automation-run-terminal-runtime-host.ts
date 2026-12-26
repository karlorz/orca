import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { peekTerminalPaneAccount } from '../../terminal/identity/terminal-pane-account-registry'
import { matchTerminalPaneAccount } from '../../terminal/identity/terminal-pane-account-match'
import {
  incarnationBoundStopProof,
  localAutomationRunRecoveryOriginAllowed
} from '../../../automations/terminal-retirement/automation-run-terminal-recovery'
import { terminalLayoutContainsLeaf } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import { acceptedRetireExitedSurface } from '../../../automations/terminal-retirement/retire-exited-surface-receipt'
import { automationRunTerminalIpcSubprocessState } from '../../../automations/terminal-retirement/automation-run-terminal-observation'
import { hasAutomationRunTerminalInputReservation } from '../../../automations/terminal-retirement/automation-run-terminal-input-reservation'
import type { CloseAutomationRunTerminalHost } from '../../../automations/terminal-retirement/close-automation-run-terminal'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type AutomationRunTerminalRuntimeBindings = {
  getTerminalHandleForPaneKey(paneKey: string): string | null
  getTerminalPtyIdForHandle(handle: string): string | null
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
  getLivePtyForHandle(handle: string): {
    pty: { ptyId: string; worktreeId: string; incarnationId?: string | null }
  } | null
  terminalRunFacts?: {
    readHeldMailNoticeAt(ptyId: string): number | null
    readUnattributedDraftSeenAt(ptyId: string): number | null
    readTypedInputRevision(ptyId: string): number
  }
  store?: RuntimeStore | null
  pendingHeldInputWriteByPty?: { has(ptyId: string): boolean }
  paneKeyForPtyId(ptyId: string): string | null
  ptyController?: {
    stopAndWait?(
      ptyId: string,
      opts: { keepHistory: true; expectedIncarnationId: string; admit: () => boolean }
    ): Promise<boolean>
  } | null
  getPtyLivenessVerdict(ptyId: string): { status: string; incarnationId?: string } | null
  getLivePtyIncarnationForPtyId?(ptyId: string): string | null
  getWorkspaceSessionHostIdsForTab(workspaceId: string, tabId: string): string[]
}

export function createAutomationRunTerminalHost(
  runtime: AutomationRunTerminalRuntimeBindings
): CloseAutomationRunTerminalHost {
  return {
    getTerminalHandleForPaneKey: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
    getTerminalPtyIdForHandle: (handle) => runtime.getTerminalPtyIdForHandle(handle),
    getAgentStatusRowsForPane: (paneKey) => runtime.getAgentStatusRowsForPane(paneKey),
    getLivePtyForHandle: (handle) => {
      const live = runtime.getLivePtyForHandle(handle)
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
      hasAutomationRunTerminalInputReservation(ptyId) ||
      Boolean(runtime.pendingHeldInputWriteByPty?.has(ptyId)),
    readExecutionHostId: (worktreeId) =>
      runtime.store?.getWorktreeMeta?.(worktreeId)?.hostId ?? null,
    canRecoverHistory: (origin) => localAutomationRunRecoveryOriginAllowed(origin),
    readRecoveryAccount: (query) => {
      const provider = query.agent
      if (provider !== 'claude' && provider !== 'antigravity' && provider !== 'codex') {
        return null
      }
      const match = matchTerminalPaneAccount(peekTerminalPaneAccount(query.ptyId), {
        provider,
        paneKey: query.paneKey,
        incarnationId: query.incarnationId,
        ...(query.sessionId !== undefined ? { sessionId: query.sessionId } : {})
      })
      return match.matched ? { accountId: match.accountId } : null
    },
    subprocessState: (ptyId) => {
      const paneKey = runtime.paneKeyForPtyId(ptyId)
      if (!paneKey) {
        return 'unknown'
      }
      return automationRunTerminalIpcSubprocessState(runtime.getAgentStatusRowsForPane(paneKey))
    },
    stopAndWait: async (ptyId, opts) => {
      if (!runtime.ptyController?.stopAndWait) {
        return false
      }
      return runtime.ptyController.stopAndWait(ptyId, opts)
    },
    readTypedInputRevision: (ptyId) => runtime.terminalRunFacts?.readTypedInputRevision(ptyId) ?? 0,
    readCurrentRun: (runId, automationId) => {
      const run = runtime.store
        ?.listAutomationRuns?.(automationId)
        ?.find((entry) => entry.id === runId)
      return run ?? null
    },
    readStopProof: (ptyId, incarnationId) =>
      incarnationBoundStopProof(
        runtime.getPtyLivenessVerdict(ptyId),
        runtime.getLivePtyIncarnationForPtyId?.(ptyId) ?? null,
        incarnationId
      ),
    retireExitedSurface: async (expected, admit) => {
      const parsed = parsePaneKey(expected.paneKey)
      if (!parsed || !expected.workspaceId || !expected.incarnationId) {
        return false
      }
      const store = runtime.store
      if (!store?.applyLayoutCommand) {
        return false
      }
      const holders = runtime.getWorkspaceSessionHostIdsForTab(expected.workspaceId, parsed.tabId)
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
        {
          durable: true,
          admit: () => (admit ? admit() : false)
        }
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
