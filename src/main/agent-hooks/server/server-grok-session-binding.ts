import { AgentHookServerLifecycle } from './server-lifecycle'
import type { AgentStatusObservationOrigin } from '../../../shared/agent-status/contracts/agent-status-observation'
import {
  sameGrokTerminalOwner,
  type GrokSessionObservation,
  type GrokSessionTerminalOwner
} from '../../../shared/grok-session-binding'
import type { EnrichedAgentHookEventPayload, IncomingAgentHookEvent } from './server-types'
import { observeGrokSessionBinding } from '../grok-session-binding'

export abstract class AgentHookServerGrokBinding extends AgentHookServerLifecycle {
  private sessionTerminalOwnerResolver:
    | ((paneKey: string) => GrokSessionTerminalOwner | null)
    | null = null

  setSessionTerminalOwnerResolver(
    resolver: (paneKey: string) => GrokSessionTerminalOwner | null
  ): void {
    this.sessionTerminalOwnerResolver = resolver
  }

  getGrokSessionObservations(): GrokSessionObservation[] {
    return Array.from(this.state.lastStatusByPaneKey.values()).flatMap((row) =>
      row.grokSessionObservation &&
      !row.grokSessionObservation.unverifiable &&
      !row.restoredUnconfirmed &&
      !row.isReplay
        ? [structuredClone(row.grokSessionObservation)]
        : []
    )
  }

  protected override applyNormalizedStatus(
    incoming: IncomingAgentHookEvent,
    onAccepted?: () => void,
    origin: AgentStatusObservationOrigin = 'hook',
    observedAt?: number,
    mutationBefore?: EnrichedAgentHookEventPayload,
    newRun = false,
    retireBinding = false,
    replacesEndedAgent = false
  ): EnrichedAgentHookEventPayload | undefined {
    const previous = this.state.lastStatusByPaneKey.get(incoming.paneKey)?.grokSessionObservation
    const owner = this.sessionTerminalOwnerResolver?.(incoming.paneKey) ?? null
    const grokSessionObservation =
      origin === 'hook'
        ? observeGrokSessionBinding(incoming, previous, owner, Date.now())
        : previous &&
            owner &&
            sameGrokTerminalOwner(previous.owner, owner) &&
            (incoming.payload.agentType === 'grok' || incoming.payload.agentType === 'unknown') &&
            !incoming.isReplay &&
            !incoming.restoredUnconfirmed
          ? previous
          : undefined
    return super.applyNormalizedStatus(
      { ...incoming, grokSessionObservation },
      onAccepted,
      origin,
      observedAt,
      mutationBefore,
      newRun,
      retireBinding,
      replacesEndedAgent
    )
  }
}
