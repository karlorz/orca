import { ipcMain } from 'electron'
import type { AgentListVerdictUpdate } from '../../../shared/agent-status/presentation/agent-list-status'
import { addFanoutListener } from '../../runtime/events/event-listener-fanout'
import type { BrowserWindow } from 'electron'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerRendererDocumentNavigation } from '../security/renderer-document-navigation'
import type { createRuntimeRendererNotificationSender } from './runtime-renderer-notification-sender'
export function registerRuntimeRendererDocumentLifecycle(
  mainWindow: BrowserWindow,
  runtime: OrcaRuntimeService,
  rendererNotifications: ReturnType<typeof createRuntimeRendererNotificationSender>
): void {
  const mainWebContents = mainWindow.webContents
  registerRendererDocumentNavigation(mainWebContents, () => {
    rendererNotifications.onMainFrameReloadStarted()
    runtime.withholdAgentList()
    const fence = runtime.markRendererReloading(mainWindow.id)
    return () => {
      if (fence && runtime.markRendererReloadCancelled(mainWindow.id, fence)) {
        rendererNotifications.onMainFrameReloadCancelled()
      }
      // The surviving document only re-sends on change.
      runtime.restoreAgentList()
    }
  })
  mainWebContents.on('did-finish-load', () => {
    rendererNotifications.onMainFrameLoadFinished()
    // Sleeping-mail changes sent while the page loaded were dropped.
    runtime.resendSleepingMailWorktrees()
  })
  mainWebContents.on('render-process-gone', () => {
    rendererNotifications.onRendererProcessGone()
    runtime.setAgentListPublication(null)
  })
}

export function registerRuntimeAgentListVerdicts(
  mainWindow: BrowserWindow,
  runtime: OrcaRuntimeService
): () => void {
  const mainWebContents = mainWindow.webContents
  // Only this window's live document speaks for the Agents list; a gone one leaves no verdicts behind.
  return addFanoutListener(
    ipcMain,
    'agentStatus:listVerdicts',
    (event: Electron.IpcMainEvent, update: AgentListVerdictUpdate | null) => {
      if (event.sender === mainWebContents && event.senderFrame === mainWebContents.mainFrame) {
        runtime.applyAgentListUpdate(update)
      }
    }
  )
}
