import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeAutomationChat } from './close-automation-chat'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { watchAutomationChatWork } from './watch-automation-chat-work'
import { isBotSessionThreadLinked } from '../bots/bot-chat-replacement'
import type { AutomationRunTerminalIdentity } from './terminal-retirement/automation-run-terminal-observation'
import type {
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './terminal-retirement/close-automation-run-terminal'

export type AutomationChatAutoCloseStore = Pick<
  Store,
  | 'listAutomationRuns'
  | 'updateAutomationRunChatAutoClose'
  | 'updateAutomationRunTerminalAutoClose'
  | 'flushPendingOrThrowAsync'
>

export type AutomationChatAutoCloseHost = {
  now: () => number
  persist: () => Promise<void>
  isThreadLinked: (sessionId: string) => boolean
  publishedWork: (
    sessionId: string
  ) => { working: boolean; actionablePrompts: readonly unknown[] } | null
  closeChat: typeof closeAutomationChat
  watchWork?: (observe: (sessionId: string) => void) => () => void
  observeRunTerminal?: (
    expected: AutomationRunTerminalIdentity
  ) => { work: { state: 'idle' | 'busy' | 'unknown' } } | null
  closeRunTerminal?: (
    input: Omit<CloseAutomationRunTerminalInput, 'persistHistory'>
  ) => Promise<CloseAutomationRunTerminalResult>
  /** Isolated GitHub fixtures may set this; production defaultHost leaves it unset. */
  enableTerminalAutoClose?: boolean
}

type RuntimeTerminalAutoClose = {
  observeAutomationRunTerminal?: AutomationChatAutoCloseHost['observeRunTerminal']
  closeAutomationRunTerminal?: AutomationChatAutoCloseHost['closeRunTerminal']
}

export function defaultAutomationChatAutoCloseHost(
  runtime: OrcaRuntimeService,
  store: AutomationChatAutoCloseStore
): AutomationChatAutoCloseHost {
  const terminal = runtime as OrcaRuntimeService & RuntimeTerminalAutoClose
  return {
    now: () => Date.now(),
    persist: () => store.flushPendingOrThrowAsync({ drainToStableGeneration: false }),
    isThreadLinked: (sessionId) => isBotSessionThreadLinked(runtime, sessionId),
    publishedWork: (sessionId) => getStructuredAgentSessionHost()?.publishedWork(sessionId) ?? null,
    closeChat: closeAutomationChat,
    watchWork: watchAutomationChatWork,
    observeRunTerminal: (expected) => terminal.observeAutomationRunTerminal?.(expected) ?? null,
    closeRunTerminal: (input) =>
      terminal.closeAutomationRunTerminal
        ? terminal.closeAutomationRunTerminal(input)
        : Promise.resolve({ closed: false, reason: 'runtime-unarmed' })
  }
}

export function automationChatIsPositivelyIdleFromWork(
  work: { working: boolean; actionablePrompts: readonly unknown[] } | null
): boolean {
  return work != null && !work.working && work.actionablePrompts.length === 0
}
