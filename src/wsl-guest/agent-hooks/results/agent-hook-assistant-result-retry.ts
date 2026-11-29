import type { AgentHookResultRetryHost } from './agent-hook-result-retry-contract'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { agentHookResultRetryAdmitted } from '../../../shared/agent-hook-result-retry-identity'
import {
  isGrokAutomationResultPending,
  recoverGrokHookResult
} from '../../../shared/agent-hook-listener/grok-result-retry'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { prefetchGrokHookResult } from '../../../shared/agent-hook-listener/grok-result-discovery'
import { pickHostTurnEnd } from '../../../shared/agent-status/contracts/agent-status-types'

export function applyAssistantResultRetry({
  host,
  source,
  body,
  original,
  env,
  version,
  requireExactOriginal,
  rearm
}: {
  host: AgentHookResultRetryHost
  source: AgentHookSource
  body: unknown
  original: AgentHookEventPayload
  env?: string
  version?: string
  requireExactOriginal: boolean
  rearm: (row: AgentHookEventPayload) => void
}): void {
  const apply = (): void => {
    if (!host.isListening()) {
      return
    }
    const current = host.state.lastStatusByPaneKey.get(original.paneKey)
    if (
      !agentHookResultRetryAdmitted(
        original,
        current,
        requireExactOriginal || source === 'grok',
        current ? isGrokAutomationResultPending(current) : false
      )
    ) {
      return
    }
    const event =
      source === 'grok'
        ? recoverGrokHookResult(body, original, current)
        : normalizeHookPayload(host.state, source, body, host.env)
    if (
      !event?.payload.lastAssistantMessage ||
      event.payload.lastAssistantMessageIsToolOutput === true
    ) {
      rearm(original)
      return
    }
    const updated = host.applyEvent({ ...event, ...pickHostTurnEnd(current) }, source, env, version)
    if (updated && isGrokAutomationResultPending(updated)) {
      rearm(updated)
    }
  }
  if (source !== 'grok') {
    apply()
    return
  }
  void Promise.resolve(
    prefetchGrokHookResult(source, body, {
      sessionId: original.providerSession?.id,
      promptId: original.providerPromptId
    })
  )
    .then(apply)
    .catch((error) =>
      process.stderr.write(`[relay-hook-server] Grok result read failed: ${String(error)}\n`)
    )
}
