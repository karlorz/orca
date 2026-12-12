import { remoteAutomationAssistantResult } from './server-remote-automation-result'
import { normalizeHostTurnRevision } from '../../../shared/agent-hook-listener/transport/agent-hook-interrupt-reconciliation'
import { trackEmptyPaneKeyHook } from './server-transport-rules'
import { restoreShedStatusFields } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { warnOnHookEnvOrVersionMismatch } from '../../../shared/agent-hook-listener/listener-limits'
import {
  canAcceptClaudeCompactCompletion,
  isClaudeCompactCompletionConsumed,
  markClaudeCompactCompletionConsumed,
  resolveLegacyCompactTrigger
} from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-compact-completion'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { IncomingAgentHookEvent } from './server-types'
import { isValidPiProviderSessionOnly } from './server-status-identity'
import * as remoteEnvelope from './server-remote-envelope-normalization'
import type { RemoteAgentStatusEnvelope } from './server-remote-envelope-normalization'
import { AgentHookServerIngestStructuredChildren } from './server-ingest-structured-children'

export abstract class AgentHookServerIngestRemote extends AgentHookServerIngestStructuredChildren {
  /** Call as each relay link starts, before its first envelope. */
  beginRemoteRelaySession(connectionId: string): void {
    this.relaySessions.begin(connectionId)
  }

  /** Relay payloads cross the SSH trust boundary and require canonical validation here. */
  ingestRemote(envelope: RemoteAgentStatusEnvelope, connectionId: string | null): void {
    const admitted = remoteEnvelope.admitRemoteAgentStatusEnvelope(envelope, connectionId, {
      resolvePaneKeyAlias: (physicalPaneKey) => this.resolvePaneKeyAlias(physicalPaneKey),
      expectedLaunchTokenHash: (paneKey) => this.hydratedLaunchTokenHashByPaneKey.get(paneKey),
      onEmptyPaneKey: () => trackEmptyPaneKeyHook(envelope, this.attributionDiagnostics)
    })
    if (!admitted) {
      return
    }
    const { trimmedConnectionId, physicalPaneKey } = admitted
    let paneKey = admitted.paneKey
    let tabId = admitted.tabId
    const fields = admitted.fields
    const { hostTurnEnd, claudeSettledRequests, ...envelopeFields } = fields
    const {
      hookEventName,
      source,
      providerPromptId,
      opensTurn,
      compactTrigger,
      worktreeId: reportedWorktreeId,
      providerSession,
      agentPresence
    } = envelopeFields
    const worktreeId = this.filedHookWorkspace(paneKey, reportedWorktreeId, trimmedConnectionId)
    if (worktreeId === null) {
      return
    }
    if (envelope.statusUnavailable === true && envelope.payload === null) {
      const previous = this.state.lastStatusByPaneKey.get(paneKey)
      if (
        (source === 'opencode' || source === 'opencode2') &&
        previous?.connectionId === trimmedConnectionId &&
        trimmedConnectionId !== null &&
        previous.worktreeId === worktreeId &&
        previous.source === source &&
        previous.launchToken === envelope.launchToken &&
        this.getAgentStatusDisposition(paneKey) !== 'suppress'
      ) {
        this.clearPaneState(paneKey, { statusUnavailable: true })
      }
      return
    }
    const age = envelope.evidenceAgeMs
    if (age !== undefined && (typeof age !== 'number' || !Number.isSafeInteger(age) || age < 0)) {
      return
    }
    const shownRow = this.state.lastStatusByPaneKey.get(paneKey)
    const validatedPayload = remoteEnvelope.resolveStatedPayload(
      envelope,
      fields,
      shownRow,
      trimmedConnectionId
    )
    if (!validatedPayload) {
      return
    }
    if (
      envelope.source !== undefined &&
      (source === 'omp' || validatedPayload.agentType === 'omp') &&
      envelope.source !== validatedPayload.agentType
    ) {
      return
    }
    const restatedRow = envelope.restatesClientRow === true ? shownRow : undefined
    // Restore shed fields only against a matching digest and turn.
    let normalizedPayload = restoreShedStatusFields(
      validatedPayload,
      envelope.shedFields,
      shownRow?.payload
    )
    if (
      envelope.providerSessionOnly === true &&
      !agentPresence?.ended &&
      !isValidPiProviderSessionOnly(providerSession, normalizedPayload.agentType)
    ) {
      return
    }
    // Older relays omit source; canonical OMP identity preserves boundary provenance.
    const effectiveSource =
      source ??
      (envelope.source === undefined && validatedPayload.agentType === 'omp' ? 'omp' : undefined)
    const remoteRootProof = this.relaySessions.rootProof(
      trimmedConnectionId,
      physicalPaneKey,
      envelope.agentPresence
    )
    const retainedLaunchTokenHash = envelope.launchToken?.trim()
      ? undefined
      : this.retainedOwnerLaunchTokenHash(paneKey, {
          worktreeId,
          connectionId: trimmedConnectionId
        })
    const { disposition: statusDisposition, liftRestartTokenFence } =
      this.resolveHookStatusDisposition(paneKey, {
        source: effectiveSource,
        rawSource: envelope.source,
        hookEventName,
        isReplay: envelope.isReplay === true,
        hasExplicitPrompt: envelope.hasExplicitPrompt === true,
        opensTurn,
        launchToken: envelope.launchToken,
        payloadAgentType: normalizedPayload.agentType,
        agentPresence,
        shownRow,
        // Relays strip unproven processes, so a missing process is not proof the host is rootless.
        remoteRooted: remoteRootProof.rooted === true,
        retainedLaunchTokenHash
      })
    if (statusDisposition === 'suppress') {
      return
    }
    const restartedAuthority =
      statusDisposition === 'restart' && effectiveSource === 'omp'
        ? this.restoreRetiredStatusRestart(paneKey)
        : undefined
    if (restartedAuthority && restartedAuthority.paneKey !== paneKey) {
      paneKey = restartedAuthority.paneKey
      tabId = parsePaneKey(paneKey)?.tabId
    }
    if (statusDisposition === 'restart') {
      // Rebind the resolved stable key so a new session cannot inherit retired observation order.
      this.observations.rebind(paneKey)
    }
    const previousStatus = this.state.lastStatusByPaneKey.get(paneKey)
    let acceptedCompactCompletion = false
    if (hookEventName === 'PreCompact' || hookEventName === 'PostCompact') {
      // PreCompact alone proves no completed compact, including on older peers.
      if (hookEventName === 'PreCompact' || source !== 'claude') {
        return
      }
      // Older relays omit the trigger; their state supplies it without bypassing ownership.
      const effectiveTrigger = resolveLegacyCompactTrigger(compactTrigger, normalizedPayload.state)
      // Older relays map auto-compaction to working; it resumes the existing turn and must not mint new work.
      if (effectiveTrigger !== 'manual' || normalizedPayload.agentType !== source) {
        return
      }
      if (
        isClaudeCompactCompletionConsumed(
          this.state.claudeConsumedCompactPromptIdByPaneKey,
          paneKey,
          providerPromptId
        ) ||
        !canAcceptClaudeCompactCompletion(previousStatus, {
          source,
          connectionId: trimmedConnectionId,
          providerPromptId,
          providerSession
        })
      ) {
        return
      }
      markClaudeCompactCompletionConsumed(
        this.state.claudeConsumedCompactPromptIdByPaneKey,
        paneKey,
        providerPromptId
      )
      // Older relays omit the boundary flag; stamp it so compact completion stays silent.
      if (normalizedPayload.sessionBoundary !== true) {
        normalizedPayload = { ...normalizedPayload, sessionBoundary: true }
      }
      acceptedCompactCompletion = true
    }
    // Accepted compact completions retain the summarized turn label, including trigger-stripped replays.
    if (
      source === 'claude' &&
      (compactTrigger !== undefined || acceptedCompactCompletion) &&
      normalizedPayload.prompt.length === 0 &&
      previousStatus?.payload.prompt
    ) {
      normalizedPayload = { ...normalizedPayload, prompt: previousStatus.payload.prompt }
    }
    const applyClaudeBackgroundWork =
      normalizedPayload.agentType === 'claude' &&
      typeof envelope.claudeRunningNonAgentTask === 'boolean' &&
      (envelope.isReplay !== true || !this.runtimeObservedStatusPaneKeys.has(paneKey))
    warnOnHookEnvOrVersionMismatch(this.state, {
      version: envelope.version,
      env: envelope.env,
      expectedEnv: this.env
    })
    const event: IncomingAgentHookEvent = {
      ...envelopeFields,
      ...hostTurnEnd,
      ...remoteRootProof,
      ...(liftRestartTokenFence ? { liftRestartTokenFence } : {}),
      ...(claudeSettledRequests ? { claudeSettledRequests } : {}),
      paneKey,
      source: effectiveSource,
      ...(restartedAuthority?.authorityRestartId
        ? { authorityRestartId: restartedAuthority.authorityRestartId }
        : {}),
      hostTurnRevision: normalizeHostTurnRevision(envelope.hostTurnRevision),
      launchToken: statusDisposition === 'restart' ? undefined : envelope.launchToken,
      tabId,
      worktreeId: worktreeId ?? restatedRow?.worktreeId,
      connectionId: trimmedConnectionId,
      hasExplicitPrompt: envelope.hasExplicitPrompt === true ? true : undefined,
      providerSession: providerSession ?? restatedRow?.providerSession,
      automationAssistantResult: remoteAutomationAssistantResult(
        envelope,
        effectiveSource,
        providerPromptId,
        normalizedPayload
      ),
      providerSessionOnly: envelope.providerSessionOnly === true ? true : undefined,
      isReplay: envelope.isReplay === true ? true : undefined,
      claudeRunningNonAgentTask:
        typeof envelope.claudeRunningNonAgentTask === 'boolean'
          ? envelope.claudeRunningNonAgentTask
          : undefined,
      codexRosterAuthority: this.relaySessions.codexRosterAuthority(
        trimmedConnectionId,
        normalizedPayload,
        envelope.shedFields
      ),
      payload: normalizedPayload
    }
    this.recordCurrentAuthorityObservation(event)
    const tasks = this.state.claudeRunningNonAgentTasksByPaneKey
    this.applyNormalizedStatus(
      event,
      () => {
        if (applyClaudeBackgroundWork) {
          if (envelope.claudeRunningNonAgentTask) {
            tasks.set(paneKey, [])
          } else {
            tasks.delete(paneKey)
          }
        }
        this.observeRemoteModelWaitHook(event)
      },
      'hook',
      typeof age === 'number' ? Math.max(0, Date.now() - age) : undefined
    )
  }
}
