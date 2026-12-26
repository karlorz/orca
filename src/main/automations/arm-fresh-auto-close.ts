import type { AutomationChatAutoClose } from './automation-chat-auto-close'
import type { FreshSurfaceAutoClose } from './launch/fresh-surface-auto-close'

export async function armFreshAutoClose(
  chatAutoClose: AutomationChatAutoClose | null | undefined,
  receipt: FreshSurfaceAutoClose,
  runId: string
): Promise<void> {
  if (
    receipt.authority === 'workspace-fresh-launch' ||
    receipt.authority === 'bot-new-conversation'
  ) {
    await chatAutoClose?.track(receipt.sessionId, runId)
    return
  }
  await chatAutoClose?.trackTerminal(runId, receipt)
}
