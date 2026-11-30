import type { TranscriptPoll } from './agent-hook-result-retry-contract'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import type { AgentTranscriptPollScheduler } from '../../../shared/agent-hook-listener/transcripts/agent-transcript-poll-scheduler'
import {
  shouldPollHookTranscript,
  nextMusePollDelay,
  hookTranscriptWatchPath
} from '../../../shared/agent-hook-listener/transcript-poll-policy'
export type TranscriptPollArgs = [
  source: AgentHookSource,
  body: unknown,
  original: AgentHookEventPayload,
  env?: string,
  version?: string,
  delayMs?: number
]
export function scheduleHookTranscriptPoll(
  scheduler: AgentTranscriptPollScheduler<TranscriptPoll>,
  state: HookListenerState,
  ...[source, body, original, env, version, delayMs]: TranscriptPollArgs
): void {
  if (source === 'claude') {
    return
  }
  // Why: a nested CLI of another kind inherits ORCA_PANE_KEY, so clearing here would silently end a live poll.
  if (source !== 'codex' && source !== 'muse') {
    return
  }
  if (!shouldPollHookTranscript(state, source, original)) {
    scheduler.clear(original.paneKey)
    return
  }
  // Codex keeps the scheduler's cadence; a Muse poll without a delay is a fresh hook's 1s poll.
  const museDelayMs = source === 'muse' ? (delayMs ?? nextMusePollDelay()) : undefined
  scheduler.schedule(
    original.paneKey,
    {
      source,
      body,
      original,
      env,
      version,
      delayMs: museDelayMs
    },
    hookTranscriptWatchPath(state, source, original.paneKey),
    museDelayMs
  )
}
