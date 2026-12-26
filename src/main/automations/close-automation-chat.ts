import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isBotSessionThreadLinked } from '../bots/bot-chat-replacement'
import { clearedInto } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../shared/orchestration/workers/worker-auto-close'

/** Only the host's idle admission can close a chat. */
export async function closeAutomationChat(input: {
  runtime: OrcaRuntimeService
  sessionId: string
  closesAt: number
  /** Start of the current grace; person sends after this keep the chat open. */
  graceStartedAt: number
  wanted: () => boolean
}): Promise<'closed' | 'busy' | 'unknown' | 'abandoned'> {
  const { runtime, sessionId, closesAt, wanted } = input
  const keepPersonInputAfter =
    input.graceStartedAt > 0 ? input.graceStartedAt : closesAt - WORKER_AUTO_CLOSE_GRACE_MS
  await runtime.ensureStructuredAgentSessionHost()
  if (!wanted()) {
    return 'unknown'
  }
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getConversation(sessionId)
  if (
    host &&
    (!record || clearedInto(record) || host.deps.store.isSessionExplicitlyClosed(sessionId))
  ) {
    return 'closed'
  }
  const admission: { state: 'idle' | 'busy' | 'unknown' } = { state: 'unknown' }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    closesHeldTab: true,
    keepPersonInputAfter,
    admitClose: (work) => {
      admission.state = work.state
      return (
        work.sessionId === sessionId &&
        work.state === 'idle' &&
        !isBotSessionThreadLinked(runtime, sessionId) &&
        wanted()
      )
    }
  })
  if (outcome.stopped) {
    return 'closed'
  }
  if (admission.state === 'busy') {
    return 'busy'
  }
  return Date.now() - closesAt >= 5 * 60_000 ? 'abandoned' : 'unknown'
}
