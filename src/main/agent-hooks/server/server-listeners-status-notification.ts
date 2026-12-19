import type {
  AgentHookProviderSessionIdentity,
  AgentHookStatusChangeEntry,
  EnrichedAgentHookEventPayload
} from './server-types'

export function buildAgentHookStatusChangeNotification(
  entries: readonly EnrichedAgentHookEventPayload[],
  runtimeObservedStatusPaneKeys: ReadonlySet<string>
): {
  statuses: AgentHookStatusChangeEntry[]
  providerSessions: AgentHookProviderSessionIdentity[]
} {
  const statuses: AgentHookStatusChangeEntry[] = []
  const providerSessions: AgentHookProviderSessionIdentity[] = []
  for (const enriched of entries) {
    const paneKey = enriched.paneKey
    if (enriched.providerSession) {
      providerSessions.push({
        paneKey,
        sessionId: enriched.providerSession.id,
        ...(enriched.providerSession.transcriptPath
          ? { transcriptPath: enriched.providerSession.transcriptPath }
          : {}),
        ...(enriched.worktreeId ? { worktreeId: enriched.worktreeId } : {})
      })
    }
    if (!enriched.providerSessionOnly) {
      statuses.push({
        paneKey,
        state: enriched.payload.state,
        receivedAt: enriched.receivedAt,
        observedInCurrentRuntime:
          Boolean(enriched.structuredHost) || runtimeObservedStatusPaneKeys.has(paneKey)
      })
    }
  }
  return { statuses, providerSessions }
}
