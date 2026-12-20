import { ClaudeHelperKillPoller } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-helper-kill-poller'
import type { IncomingAgentHookEvent, EnrichedAgentHookEventPayload } from './server-types'
import { AgentHookServerStatusUpdate } from './server-status-update'
export abstract class AgentHookServerClaudeObservations extends AgentHookServerStatusUpdate {
  private observedLocalHook?: { accepted: boolean; receivedAt?: number }
  protected readonly claudeHelperKills = new ClaudeHelperKillPoller(this.state, {
    current: (paneKey) => this.state.lastStatusByPaneKey.get(paneKey),
    publish: (event) => {
      this.applyRestatedStatus(event)
    },
    listening: () =>
      this.server?.listening === true && this.statusHooksEnabled && this.ownerStateInitialized
  })

  protected applyObservedLocalHook(
    incoming: IncomingAgentHookEvent,
    onAccepted?: () => void,
    receivedAt?: number
  ): EnrichedAgentHookEventPayload | undefined {
    const previous = this.observedLocalHook
    const context = { accepted: false, receivedAt }
    const isLocalClaude = incoming.payload.agentType === 'claude' && incoming.connectionId === null
    this.observedLocalHook = isLocalClaude ? context : undefined
    const accept = () => (onAccepted?.(), (context.accepted = true))
    try {
      return this.applyNormalizedStatus(incoming, accept, 'hook', receivedAt)
    } finally {
      this.observedLocalHook = previous
    }
  }

  protected override commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true
  ): boolean {
    const hook = this.observedLocalHook
    // Held/restated rows retain their stamp; only a newly admitted typed hook owns observation.
    if (hook?.accepted) {
      hook.accepted = false
      if (after?.observation?.origin === 'hook' && after.observation !== before?.observation) {
        this.claudeHelperKills.schedule(after, hook.receivedAt)
      }
    }
    return super.commitStatusRowMutation(before, after, emit)
  }

  protected activateClaudeHelperObservations(): void {
    this.claudeHelperKills.activate()
  }
  protected setClaudeBackgroundEvidence(
    paneKey: string,
    runningTasks: readonly string[] | undefined,
    hasActiveCron: boolean
  ): void {
    if (runningTasks) {
      this.state.claudeRunningNonAgentTasksByPaneKey.set(paneKey, runningTasks)
    } else {
      this.state.claudeRunningNonAgentTasksByPaneKey.delete(paneKey)
    }
    if (hasActiveCron) {
      this.state.claudeActiveSessionCronPaneKeys.add(paneKey)
    } else {
      this.state.claudeActiveSessionCronPaneKeys.delete(paneKey)
    }
  }
}
