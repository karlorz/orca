import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusSessionOwner } from '../../../shared/agent-status/identity/agent-status-terminal-owner'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  isPiRowRestatement,
  restatePiRow
} from '../../../shared/agent-hook-listener/providers/pi-family/pi-row-restatement'
import { isWslHookRelayConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { MAX_PANE_KEY_LEN } from '../../../shared/agent-hook-listener/listener-limits'
import { AGENT_HOOK_SPOOL_MAX_AGE_MS } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { launchTokenHash } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import {
  AGENT_STATUS_LEGACY_UNADVERTISED_PEER_CAPABILITIES,
  canAdmitLegacyAgentStatus,
  olderPeerAgentStatusLegacyMode
} from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import {
  normalizeRemoteEnvelopeFields,
  type RemoteEnvelopeFields
} from './server-remote-envelope-fields'

export type RemoteAgentStatusEnvelope = {
  automationAssistantResult?: unknown
  paneKey: string
  tabId?: string
  worktreeId?: string
  env?: string
  version?: string
  launchToken?: string
  hostTurnRevision?: unknown
  hasExplicitPrompt?: boolean
  promptInteractionKey?: string
  agentPresence?: unknown
  endedByUser?: unknown
  hookEventName?: string
  source?: unknown
  providerPromptId?: unknown
  grokPromptBoundary?: unknown
  opensTurn?: unknown
  compactTrigger?: unknown
  toolUseId?: string
  claudeSettledRequests?: unknown
  toolAgentId?: string
  teammateName?: string
  toolAgentType?: string
  providerSession?: unknown
  providerSessionOnly?: unknown
  restatesClientRow?: unknown
  isReplay?: boolean
  turnEndedAt?: unknown
  turnEndDisposition?: unknown
  /** Fields shed to fit the relay frame; validate before restoration. */
  shedFields?: unknown
  claudeRunningNonAgentTask?: unknown
  /** Producing peer capabilities; absent on older peers, which use legacy defaults. */
  advertisedAgentStatusCapabilities?: readonly string[]
  statusUnavailable?: unknown
  evidenceAgeMs?: unknown
  spooledAgeMs?: unknown
  payload: unknown
}

export type { RemoteEnvelopeFields }

export function resolveRemoteEvidenceObservedAt(
  envelope: Pick<RemoteAgentStatusEnvelope, 'evidenceAgeMs' | 'spooledAgeMs' | 'isReplay'>
): number | undefined | null {
  const { evidenceAgeMs: age, spooledAgeMs, isReplay } = envelope
  if (
    (age !== undefined && (typeof age !== 'number' || !Number.isSafeInteger(age) || age < 0)) ||
    (spooledAgeMs !== undefined &&
      (isReplay !== true ||
        typeof spooledAgeMs !== 'number' ||
        !Number.isSafeInteger(spooledAgeMs) ||
        spooledAgeMs < 0 ||
        spooledAgeMs > AGENT_HOOK_SPOOL_MAX_AGE_MS))
  ) {
    return null
  }
  return age !== undefined ? Math.max(0, Date.now() - age) : undefined
}

/** The turn an envelope states; a relay without the row sends only the change, so this host's own row supplies it. */
export function resolveStatedPayload(
  envelope: RemoteAgentStatusEnvelope,
  { source, hookEventName, worktreeId, providerSession }: RemoteEnvelopeFields,
  shownRow: AgentHookEventPayload | undefined,
  connectionId: string | null
): ParsedAgentStatusPayload | null {
  const payload = normalizeAgentStatusPayload(envelope.payload)
  if (!payload || envelope.restatesClientRow !== true) {
    return payload
  }
  // Pi's curl fallback posts straight to this host while its WSL relay is down, unstamping the row it still owns.
  const unstampedByFallback =
    shownRow?.connectionId === null &&
    isWslHookRelayConnectionId(connectionId) &&
    providerSession !== undefined &&
    shownRow.providerSession?.id === providerSession.id
  return shownRow &&
    isPiRowRestatement(source, hookEventName) &&
    sameAgentStatusSessionOwner(unstampedByFallback ? { ...shownRow, connectionId } : shownRow, {
      connectionId,
      worktreeId,
      providerSession
    })
    ? restatePiRow(shownRow, hookEventName, payload)
    : null
}

export { normalizeRemoteEnvelopeFields }

export function normalizeRemoteConnectionId(connectionId: unknown): string | null | undefined {
  if (connectionId === null) {
    return null
  }
  return typeof connectionId === 'string' ? connectionId.trim() || undefined : undefined
}

export type AdmittedRemoteAgentStatus = {
  trimmedConnectionId: string | null
  physicalPaneKey: string
  paneKey: string
  parsedPaneKey: NonNullable<ReturnType<typeof parsePaneKey>>
  tabId: string | undefined
  fields: RemoteEnvelopeFields
}

export function admitRemoteAgentStatusEnvelope(
  envelope: RemoteAgentStatusEnvelope,
  connectionId: string | null,
  deps: {
    resolvePaneKeyAlias: (physicalPaneKey: string) => string
    expectedLaunchTokenHash: (paneKey: string) => string | undefined
    onEmptyPaneKey: () => void
  }
): AdmittedRemoteAgentStatus | null {
  if (
    !canAdmitLegacyAgentStatus(
      'main-status-update',
      olderPeerAgentStatusLegacyMode(
        envelope?.advertisedAgentStatusCapabilities ??
          AGENT_STATUS_LEGACY_UNADVERTISED_PEER_CAPABILITIES
      )
    )
  ) {
    return null
  }
  const trimmedConnectionId = normalizeRemoteConnectionId(connectionId)
  if (trimmedConnectionId === undefined) {
    return null
  }
  if (!envelope || typeof envelope.paneKey !== 'string') {
    return null
  }
  const physicalPaneKey = envelope.paneKey.trim()
  const paneKey = deps.resolvePaneKeyAlias(physicalPaneKey)
  const parsedPaneKey = parsePaneKey(paneKey)
  if (paneKey.length === 0) {
    deps.onEmptyPaneKey()
    return null
  }
  if (paneKey.length > MAX_PANE_KEY_LEN || !parsedPaneKey) {
    return null
  }
  if (
    (envelope.isReplay !== undefined && typeof envelope.isReplay !== 'boolean') ||
    (envelope.launchToken !== undefined && typeof envelope.launchToken !== 'string')
  ) {
    return null
  }
  if (envelope.isReplay === true) {
    const expectedLaunchTokenHash = deps.expectedLaunchTokenHash(paneKey)
    const actualLaunchTokenHash = launchTokenHash(envelope.launchToken)
    if (expectedLaunchTokenHash && actualLaunchTokenHash !== expectedLaunchTokenHash) {
      return null
    }
  }
  if (envelope.tabId !== undefined && typeof envelope.tabId !== 'string') {
    return null
  }
  if (envelope.worktreeId !== undefined && typeof envelope.worktreeId !== 'string') {
    return null
  }
  const reportedTabId =
    envelope.tabId !== undefined && envelope.tabId.trim().length > 0
      ? envelope.tabId.trim()
      : undefined
  if (
    paneKey === physicalPaneKey &&
    reportedTabId !== undefined &&
    reportedTabId !== parsedPaneKey.tabId
  ) {
    return null
  }
  return {
    trimmedConnectionId,
    physicalPaneKey,
    paneKey,
    parsedPaneKey,
    tabId: paneKey !== physicalPaneKey ? parsedPaneKey.tabId : reportedTabId,
    fields: normalizeRemoteEnvelopeFields(envelope)
  }
}
