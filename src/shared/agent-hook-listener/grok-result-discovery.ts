import type { HookListenerState } from './listener-state'
import { readGrokCompletedUpdateResult } from './grok-completed-update-result'
import { readGrokHomeEnvelope, readGrokSessionMetadata } from './grok-session-metadata'
export {
  readBoundedString,
  readGrokHomeEnvelope,
  hasControlCharacter,
  readGrokSessionMetadata
} from './grok-session-metadata'

import type { AgentHookSource } from './transport/agent-hook-relay'
import {
  buildGrokChatHistoryPathCandidates,
  findGrokChatHistoryBySessionId,
  getCachedGrokChatHistoryBySessionId,
  resolveGrokChatHistoryPathSync
} from './providers/grok/grok-session-paths'
import {
  findGrokAgentHostTranscriptBySessionId,
  getCachedGrokAgentHostTranscriptBySessionId
} from './providers/grok/grok-agent-host-paths'
import { parseAgentHookJson } from './request-body'
import { readLastAssistantFromTranscriptOnce } from './transcript-reader'
import { isGrokEvent } from './provider-event-names'
import { isAntigravityStopStillBusy } from './providers/antigravity/antigravity-event-rules'

export function parseHookBodyPayloadRecord(body: unknown): Record<string, unknown> | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  const rawPayload = (body as Record<string, unknown>).payload
  const payload =
    typeof rawPayload === 'string'
      ? (() => {
          try {
            return parseAgentHookJson(rawPayload)
          } catch {
            return null
          }
        })()
      : rawPayload
  return typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)
    : null
}

export function getGrokChatHistoryPath(
  hookPayload: Record<string, unknown>,
  grokHome?: string
): string | undefined {
  const metadata = readGrokSessionMetadata(hookPayload, grokHome)
  if (!metadata) {
    return undefined
  }
  const resolved = resolveGrokChatHistoryPathSync({
    sessionId: metadata.sessionId,
    cwd: metadata.cwd ?? null,
    sessionsDir: metadata.sessionsDir
  })
  if (resolved) {
    return resolved
  }
  const cached =
    getCachedGrokChatHistoryBySessionId(metadata.sessionsDir, metadata.sessionId) ??
    getCachedGrokAgentHostTranscriptBySessionId(metadata.agentHostProjectsDir, metadata.sessionId)
  if (cached) {
    return cached
  }
  // SessionEnd can precede the final write; return a plausible path even before it exists.
  if (!metadata.cwd) {
    return undefined
  }
  return (
    buildGrokChatHistoryPathCandidates({
      sessionId: metadata.sessionId,
      cwd: metadata.cwd,
      sessionsDir: metadata.sessionsDir
    })[0] ?? undefined
  )
}

export function readLastAssistantFromGrokChatHistory(
  hookPayload: Record<string, unknown>,
  grokHome?: string
): string | undefined {
  const chatHistoryPath = getGrokChatHistoryPath(hookPayload, grokHome)
  if (!chatHistoryPath) {
    return undefined
  }
  return readLastAssistantFromTranscriptOnce(chatHistoryPath)
}

export function hasPendingAgentResultText(
  source: AgentHookSource,
  body: unknown,
  state?: string
): boolean {
  const envelope =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
  const record = parseHookBodyPayloadRecord(body)
  if (!record) {
    return false
  }
  if (hasExplicitLastAssistantResult(record)) {
    return false
  }
  if (source === 'copilot') {
    // Copilot uses message as reply text; Grok/Antigravity use it as status.
    if (hasNonEmptyString(record.message)) {
      return false
    }
    const transcriptPath = record.transcript_path ?? record.transcriptPath
    return typeof transcriptPath === 'string' && transcriptPath.trim().length > 0
  }
  const eventName =
    envelope?.hook_event_name ??
    envelope?.hookEventName ??
    record.hook_event_name ??
    record.hookEventName
  if (source === 'antigravity' && eventName === 'Stop') {
    if ((state !== undefined && state !== 'done') || isAntigravityStopStillBusy(record)) {
      return false
    }
    const transcriptPath = record.transcriptPath ?? record.transcript_path
    return typeof transcriptPath === 'string' && transcriptPath.trim().length > 0
  }
  const pendingGrokDiscovery = preparePendingGrokResultDiscovery(source, body)
  if (pendingGrokDiscovery) {
    void pendingGrokDiscovery
    return true
  }
  return false
}

export function hasNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

export function hasExplicitLastAssistantResult(record: Record<string, unknown>): boolean {
  return (
    hasNonEmptyString(record.last_assistant_message) ||
    hasNonEmptyString(record.lastAssistantMessage)
  )
}

/** Start bounded discovery only for a Grok completion that still needs result text. */
export function prefetchGrokHookResult(
  source: AgentHookSource,
  body: unknown,
  activeTurn?: { sessionId?: string; promptId?: string },
  state?: Pick<HookListenerState, 'grokActiveTurnByPaneKey'>
): Promise<void> | null {
  if (source !== 'grok') {
    return null
  }
  const envelope =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
  const record = parseHookBodyPayloadRecord(body)
  if (!record || hasExplicitLastAssistantResult(record)) {
    return null
  }
  const eventName =
    envelope?.hook_event_name ??
    envelope?.hookEventName ??
    record.hook_event_name ??
    record.hookEventName
  if (!isGrokEvent(eventName, 'stop', 'stop_failure', 'stop_cancelled', 'session_end')) {
    return null
  }
  const metadata = readGrokSessionMetadata(
    record,
    envelope ? readGrokHomeEnvelope(envelope) : undefined
  )
  if (!metadata) {
    return null
  }
  const paneKey = typeof envelope?.paneKey === 'string' ? envelope.paneKey.trim() : undefined
  activeTurn ??= paneKey ? state?.grokActiveTurnByPaneKey.get(paneKey) : undefined
  const recordForTurn =
    record.promptId === undefined &&
    record.prompt_id === undefined &&
    activeTurn?.sessionId === metadata.sessionId
      ? { ...record, promptId: activeTurn.promptId }
      : record
  const transcriptLookup = findGrokChatHistoryBySessionId(
    metadata.sessionsDir,
    metadata.sessionId
  ).then((legacy) =>
    legacy
      ? undefined
      : findGrokAgentHostTranscriptBySessionId(metadata.agentHostProjectsDir, metadata.sessionId)
  )
  const completedResult = readGrokCompletedUpdateResult(
    recordForTurn,
    envelope ? readGrokHomeEnvelope(envelope) : undefined
  )
  return Promise.all([completedResult, transcriptLookup]).then(() => undefined)
}

export function preparePendingGrokResultDiscovery(
  source: AgentHookSource,
  body: unknown,
  activeTurn?: { sessionId?: string; promptId?: string }
): Promise<void> | null {
  return prefetchGrokHookResult(source, body, activeTurn)
}
