import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { randomUUID } from 'node:crypto'
import {
  AGENT_SESSION_BOUND_CONTROL_CAPABILITY,
  type AgentSessionControlTarget,
  type AgentSessionControlTargetResult
} from '../../../shared/agent-session-bound-control'
import {
  canonicalAgentSessionDigest,
  refuseUnlessWriterAdmitted
} from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { refuse } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionMutationContext } from './operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHostDeps } from './host/structured-agent-session-host-types'
import { holdsLiveProviderChild } from './host/structured-agent-session-provider-child'
import { hostStructuredAgentSessionCurrentWork } from './observations/structured-agent-session-host-current-work'

export function readBoundControlBinding(deps: StructuredAgentSessionHostDeps, sessionId: string) {
  if (deps.adapter.controlBinding) {
    return deps.adapter.controlBinding(sessionId)
  }
  // Production deps.adapter is the router; controlBinding lives on the registered provider adapter.
  return deps.agents.registration('grok')?.adapter.controlBinding?.(sessionId) ?? null
}

export class StructuredAgentSessionControlTargets {
  private readonly runtimeId = randomUUID()
  private revision = 0
  private readonly snapshots = new Map<
    string,
    { stamp: string; target: AgentSessionControlTarget }
  >()
  constructor(private readonly context: () => StructuredAgentSessionMutationContext) {}

  resolve = async (params: {
    provider: 'grok'
    nativeSessionId: string
  }): Promise<AgentSessionControlTargetResult> => {
    const context = this.context()
    const matches = this.matches(params.nativeSessionId)
    if (matches.length !== 1) {
      this.invalidateSnapshotsForNative(params.nativeSessionId, matches)
      return { supported: false, reason: matches.length ? 'ambiguous' : 'unresolvable' }
    }
    return context.serialize(matches[0], async () => {
      const currentMatches = this.matches(params.nativeSessionId)
      if (currentMatches.length !== 1 || currentMatches[0] !== matches[0]) {
        this.invalidateSnapshotsForNative(
          params.nativeSessionId,
          currentMatches.length ? currentMatches : matches
        )
        return { supported: false, reason: 'ambiguous' }
      }
      return this.read(matches[0])
    })
  }

  private invalidateSnapshotsForNative(
    nativeSessionId: string,
    sessionIds: readonly string[]
  ): void {
    for (const sessionId of sessionIds) {
      this.snapshots.delete(sessionId)
    }
    for (const [sessionId, snapshot] of this.snapshots) {
      if (snapshot.target.nativeSessionId === nativeSessionId) {
        this.snapshots.delete(sessionId)
      }
    }
  }

  private matches(nativeSessionId: string): string[] {
    const { deps } = this.context()
    return deps.store
      .listRecords()
      .filter((record) => {
        return (
          record.provider === 'grok' &&
          agentSessionProviderHandleChainHead(record?.providerHandleChain)?.handle.nativeId ===
            nativeSessionId
        )
      })
      .map((record) => record.sessionId)
  }

  async read(sessionId: string, ownMessageId?: string): Promise<AgentSessionControlTargetResult> {
    const { sessions, deps } = this.context()
    const session = sessions.get(sessionId)
    const record = deps.store.getRecord(sessionId)
    const child = session?.child
    const binding = readBoundControlBinding(deps, sessionId)
    if (
      !record ||
      record.provider !== 'grok' ||
      !session ||
      !child ||
      !binding ||
      child.close ||
      child.phase !== 'ready' ||
      refuseUnlessWriterAdmitted(record.lease) ||
      !holdsLiveProviderChild(
        session,
        record.lease.runtimeFence,
        (generation) => deps.adapter.holdsLiveProviderProcess?.(sessionId, generation) === true
      )
    ) {
      this.snapshots.delete(sessionId)
      return { supported: false, reason: 'unsupported' }
    }
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const nativeSessionId = agentSessionProviderHandleChainHead(record?.providerHandleChain)?.handle
      .nativeId
    if (
      head?.handle.transport !== 'acp' ||
      head.handle.agent !== 'grok' ||
      !nativeSessionId ||
      nativeSessionId !== binding.nativeSessionId ||
      child.generation !== binding.acquisitionGeneration
    ) {
      this.snapshots.delete(sessionId)
      return { supported: false, reason: 'nativeMismatch' }
    }
    const before = session.journal.cursor()
    const currentWork = await hostStructuredAgentSessionCurrentWork(
      { store: deps.store, sessions },
      sessionId
    )
    if (!currentWork) {
      this.snapshots.delete(sessionId)
      return { supported: false, reason: 'nativeMismatch' }
    }
    const turnId = currentWork.activeTurnId()
    const pendingSubmissions =
      turnId === null ? await session.journal.reads.pendingSubmissions() : []
    // Final synchronous recheck after the last await: re-read live child object, generation, writer
    // lease/fence/location, provider handle head and ACP binding instead of trusting cursor alone.
    const currentRecord = deps.store.getRecord(sessionId)
    const currentSession = sessions.get(sessionId)
    const currentChild = currentSession?.child
    const currentBinding = readBoundControlBinding(deps, sessionId)
    const currentHead = currentRecord
      ? agentSessionProviderHandleChainHead(currentRecord.providerHandleChain)
      : undefined
    const after = session.journal.cursor()
    const identity = {
      executionHostId: record.location.executionHostId,
      runtimeId: this.runtimeId,
      sessionId,
      provider: 'grok' as const,
      nativeSessionId,
      turnId,
      runtimeFence: record.lease.runtimeFence,
      acquisitionGeneration: binding.acquisitionGeneration
    }
    if (
      currentSession !== session ||
      !currentChild ||
      currentChild !== child ||
      currentChild.close ||
      currentChild.phase !== 'ready' ||
      !currentRecord ||
      currentRecord.provider !== 'grok' ||
      refuseUnlessWriterAdmitted(currentRecord.lease) ||
      currentRecord.lease.runtimeFence !== record.lease.runtimeFence ||
      currentRecord.lease.claimStatus !== record.lease.claimStatus ||
      currentRecord.lease.handoffStage !== record.lease.handoffStage ||
      currentRecord.lease.provenHandleLinkId !== record.lease.provenHandleLinkId ||
      canonicalAgentSessionDigest(currentRecord.location) !== canonicalAgentSessionDigest(record.location) ||
      !currentHead ||
      currentHead.handle.transport !== 'acp' ||
      currentHead.handle.agent !== 'grok' ||
      currentHead.handle.nativeId !== nativeSessionId ||
      !currentBinding ||
      canonicalAgentSessionDigest(currentBinding) !== canonicalAgentSessionDigest(binding) ||
      currentChild.generation !== currentBinding.acquisitionGeneration ||
      !holdsLiveProviderChild(
        session,
        currentRecord.lease.runtimeFence,
        (generation) => deps.adapter.holdsLiveProviderProcess?.(sessionId, generation) === true
      ) ||
      turnId !== currentBinding.turnId ||
      before.epoch !== after.epoch ||
      before.sequence !== after.sequence ||
      (turnId === null &&
        (deps.adapter.holdsDispatch?.(sessionId) ||
          pendingSubmissions.some((s) => s.clientMessageId !== ownMessageId && s.dispatchState === 'pending')))
    ) {
      this.snapshots.delete(sessionId)
      return { supported: false, reason: 'inFlightUnresolved' }
    }
    const pending = currentWork.actionablePrompts().map((item) => [item.itemId, item.revision])
    // External snapshot stamp binds full identity plus cursor/stop/prompt/canFollowUp/canStop state; fail-closed
    // branches in read and resolve above invalidate affected snapshots so restored state mints fresh revision/token.
    const stamp = canonicalAgentSessionDigest({
      ...identity,
      cursor: after,
      stopRevision: session.journal.stopMarks.revision(),
      prompts: pending,
      promptPending: binding.promptPending,
      canFollowUp: binding.canFollowUp,
      canStop: turnId !== null
    })
    let snapshot = this.snapshots.get(sessionId)
    if (!snapshot || snapshot.stamp !== stamp) {
      snapshot = { stamp, target: { ...identity, revision: ++this.revision, token: randomUUID() } }
      this.snapshots.set(sessionId, snapshot)
    }
    return {
      supported: true,
      capability: AGENT_SESSION_BOUND_CONTROL_CAPABILITY,
      target: snapshot.target,
      canFollowUp:
        binding.canFollowUp && turnId === null && !binding.promptPending && pending.length === 0,
      canStop: turnId !== null
    }
  }

  validateIdentity(target: AgentSessionControlTarget, current?: AgentSessionControlTargetResult) {
    // Final synchronous identity/authority guard (not a second full ticket/cursor check).
    if (current === undefined) {
      const { deps, sessions } = this.context()
      const record = deps.store.getRecord(target.sessionId)
      const session = sessions.get(target.sessionId)
      const child = session?.child
      const binding = readBoundControlBinding(deps, target.sessionId)
      const head = record
        ? agentSessionProviderHandleChainHead(record.providerHandleChain)
        : undefined
      current =
        record &&
        record.provider === 'grok' &&
        session &&
        child &&
        binding &&
        !child.close &&
        child.phase === 'ready' &&
        !refuseUnlessWriterAdmitted(record.lease) &&
        child.generation === binding.acquisitionGeneration &&
        holdsLiveProviderChild(
          session,
          record.lease.runtimeFence,
          (generation) =>
            deps.adapter.holdsLiveProviderProcess?.(target.sessionId, generation) === true
        ) &&
        head?.handle.transport === 'acp' &&
        head.handle.agent === 'grok' &&
        head.handle.nativeId === binding.nativeSessionId
          ? {
              supported: true,
              capability: AGENT_SESSION_BOUND_CONTROL_CAPABILITY,
              target: {
                ...target,
                executionHostId: record.location.executionHostId,
                runtimeId: this.runtimeId,
                nativeSessionId: binding.nativeSessionId,
                runtimeFence: record.lease.runtimeFence,
                turnId: binding.turnId,
                acquisitionGeneration: binding.acquisitionGeneration
              },
              canFollowUp: binding.canFollowUp && !binding.promptPending,
              canStop: binding.turnId !== null
            }
          : { supported: false, reason: 'unsupported' }
    }
    const { token: _token, revision: _revision, ...identity } = target
    if (current.supported) {
      const { token: _currentToken, revision: _currentRevision, ...now } = current.target
      if (canonicalAgentSessionDigest(now) === canonicalAgentSessionDigest(identity)) {
        return null
      }
    }
    return refuse(
      'agent_session_ownership_unknown',
      { reason: 'leaseMoved' },
      'The provider target changed before cancellation.'
    )
  }

  async validate(target: AgentSessionControlTarget, followUp: boolean) {
    const current = await this.read(target.sessionId)
    if (
      !current.supported ||
      canonicalAgentSessionDigest(current.target) !== canonicalAgentSessionDigest(target)
    ) {
      return refuse(
        'agent_session_ownership_unknown',
        { reason: 'leaseMoved' },
        'The exact control target is no longer current. Read a new target before a new operation.'
      )
    }
    return followUp && !current.canFollowUp
      ? refuse(
          'agent_session_operation_invalid',
          { reason: 'promptPending' },
          'This session is waiting for a response or conversation command and cannot take a follow-up.'
        )
      : null
  }
}
