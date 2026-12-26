import type { ConversationChat } from '../external-conversations/external-conversation-chat'
import type { AutomationRun } from '../../shared/automations/history/automation-run'

/** Missing published work is unknown, never idle. */
export function automationChatIsPositivelyIdle(
  chat: ConversationChat | null,
  sessionId: string
): boolean {
  const work = chat?.publishedWork(sessionId)
  return Boolean(work) && !work.working && work.actionablePrompts.length === 0
}

export function runHasAutomationLifecycle(
  run: Pick<AutomationRun, 'chatAutoClose'> & {
    terminalAutoClose?: AutomationRun['terminalAutoClose']
  }
): boolean {
  return Boolean(run.chatAutoClose || run.terminalAutoClose)
}
