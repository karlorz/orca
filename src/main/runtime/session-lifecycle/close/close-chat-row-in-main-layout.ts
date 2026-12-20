import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { closeMobileStructuredSessionPresentation } from '../../session-tabs/chat/structured-session-tab-presentation'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeSessionTabCloseReason,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { StructuredSessionSurfaceRuntime } from '../../agent-session/lifecycle/structured-agent-session-close'

export async function closeChatRowInMainLayout(
  runtime: WeakKey,
  host: {
    applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
    getWorkspaceSessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null | undefined
  },
  worktreeId: string,
  sessionId: string,
  force: boolean | undefined
): Promise<boolean> {
  if (!startedMainTerminalSurfaces(runtime)?.ownsWorkspace(worktreeId)) {
    return false
  }
  const layoutTabId = host
    .getWorkspaceSessionForWorktree(worktreeId)
    ?.unifiedTabs?.[worktreeId]?.find((entry) => savedSessionId(entry) === sessionId)?.id
  if (!layoutTabId) {
    return false
  }
  const tabIds: [string] = [layoutTabId]
  const reply = await host.applyLayoutCommand({
    type: 'closeTabs',
    workspace: worktreeId,
    tabIds,
    ...(force ? { force: true } : {})
  })
  const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
  if (refusal) {
    throw new Error(refusal)
  }
  return Boolean(reply.ok)
}

export async function commitMobileAgentSessionClose(
  runtime: WeakKey &
    StructuredSessionSurfaceRuntime & {
      applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
      getWorkspaceSessionForWorktree: (
        worktreeId: string
      ) => WorkspaceSessionState | null | undefined
      workspaceSessions: { tryGetHostId: (worktreeId: string) => string | null | undefined }
      mobileSessionTabsByWorktree: {
        get: (worktreeId: string) => { tabs: RuntimeMobileSessionTabsSnapshot['tabs'] } | undefined
      }
      windowNotifierFor: (
        worktreeId: string
      ) => Parameters<typeof closeMobileStructuredSessionPresentation>[0]['notifier']
    },
  input: {
    tab: RuntimeMobileSessionAgentTab
    worktreeId: string
    force?: boolean
    reason?: RuntimeSessionTabCloseReason
  }
): Promise<boolean> {
  const committed = await closeMobileStructuredSessionPresentation({
    tab: input.tab,
    worktreeId: input.worktreeId,
    reason: input.reason,
    local: () =>
      runtime.workspaceSessions.tryGetHostId(input.worktreeId) === LOCAL_EXECUTION_HOST_ID,
    rows: () => runtime.mobileSessionTabsByWorktree.get(input.worktreeId)?.tabs,
    notifier: runtime.windowNotifierFor(input.worktreeId),
    runtime
  })
  return (
    committed ||
    (await closeChatRowInMainLayout(
      runtime,
      runtime,
      input.worktreeId,
      input.tab.sessionId,
      input.force
    ))
  )
}
