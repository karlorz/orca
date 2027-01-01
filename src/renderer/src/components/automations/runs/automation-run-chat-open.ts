import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { openExistingStructuredSession } from '@/lib/agent-session/open/open-existing-structured-session'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { activateWslMovedWorkspace } from '@/lib/workspace/activation/wsl-moved-chat-activation'
import { useAppStore } from '@/store/index'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'

export async function openRunChat(
  worktreeId: string,
  sessionId: string,
  environmentId: string | null,
  revealWorkspace: (workspaceId: string) => boolean
): Promise<void> {
  const target = environmentId
    ? ({ kind: 'environment', environmentId } as const)
    : ({ kind: 'local' } as const)
  if (isBotGroupMemberSession(sessionId)) {
    await activateAiVaultStructuredSession(
      { structuredSession: { workspaceId: worktreeId, sessionId } },
      undefined,
      target
    )
    return
  }
  try {
    await openExistingStructuredSession(
      { workspaceId: worktreeId, sessionId },
      {
        target,
        initialize: () => {
          if (revealWorkspace(worktreeId)) {
            return true
          }
          toast.error(workspaceUnavailableMessage())
          return false
        },
        present: (outcome, result) => {
          if (result.kind === 'opened') {
            const workspace = result.target.worktreeId
            if (
              useAppStore.getState().activeWorktreeId !== workspace &&
              !activateWslMovedWorkspace(workspace)
            ) {
              revealWorkspace(workspace)
            }
          } else if (result.kind === 'failed' && result.failure.reason === 'workspace-missing') {
            toast.error(workspaceUnavailableMessage())
          } else if (outcome !== 'activated') {
            runChatUnavailable()
          }
        },
        onError: runChatUnavailable
      }
    )
  } catch {
    // The initiating interaction owns error feedback, including when this click joins it.
  }
}

export function runChatUnavailable(): void {
  toast.message(
    translate(
      'components.automations.runChatUnavailable',
      'Run chat is unavailable. Showing its workspace; any saved output remains in Run Details.'
    )
  )
}

export function workspaceUnavailableMessage(): string {
  return translate(
    'auto.components.automations.AutomationsPage.e1bf9b1512',
    'Workspace is not available.'
  )
}

export async function openRunTerminalOnOwner(
  worktreeId: string,
  environmentId: string,
  paneRef: { tabId: string; leafId: string },
  expectedPairingRevision?: number
): Promise<boolean> {
  const opened = await activateWebRuntimeSessionTab({
    worktreeId,
    tabId: paneRef.tabId,
    environmentId,
    leafId: paneRef.leafId,
    expectedPairingRevision,
    expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(useAppStore.getState(), worktreeId)
  })
  if (!opened) {
    toast.error(
      translate('components.automations.runTerminalUnavailable', 'Run terminal is unavailable.')
    )
  }
  return opened
}
