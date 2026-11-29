import { AGENT_SESSION_REWIND_REASONS } from './agent-session-rewind-reasons'
import type {
  AgentSessionRewindInput,
  AgentSessionRewindNotice
} from './agent-session-rewind-request'
import type { AgentSessionWriteFailure } from '../../failures/agent-session-write-failure'
import { nativeChatRewindOffered } from '../../../native-chat/transcript/turns/native-chat-rewind-eligibility'

export function agentSessionRewindReasonNotice(
  reason: string | undefined
): AgentSessionRewindNotice {
  return AGENT_SESSION_REWIND_REASONS.find((value) => value === reason) ?? 'refused'
}

/** Which rewind check refused; `outcome-unknown` whenever nothing proves the rewind did not run. */
export function rewindFailureReason(failure: AgentSessionWriteFailure): string | undefined {
  if (failure.kind === 'unconfirmed') {
    return 'outcome-unknown'
  }
  if (failure.kind === 'failed') {
    return undefined
  }
  if (failure.code === 'agent_session_operation_unknown') {
    return 'outcome-unknown'
  }
  if (failure.code === 'structured_agent_session_unsupported') {
    return 'unsupported'
  }
  return failure.details && 'rewindReason' in failure.details
    ? failure.details.rewindReason
    : undefined
}

export function blockedNotice(input: AgentSessionRewindInput): AgentSessionRewindNotice | null {
  if (input.hostBlockedReason) {
    return agentSessionRewindReasonNotice(input.hostBlockedReason)
  }
  if (input.support?.supported === false && !nativeChatRewindOffered(input.support)) {
    return agentSessionRewindReasonNotice(input.support.reason)
  }
  const { state } = input
  if (!input.support || !state.epoch || state.fence === null || state.status !== 'ready') {
    return 'unavailable'
  }
  return input.blocked ? 'busy' : null
}

/** Whether the message went back; read from the state the user confirmed against. */
export function returnTargetToComposer(input: AgentSessionRewindInput, itemId: string): boolean {
  const target = input.state.items.find((item) => item.itemId === itemId)
  if (!input.returnToComposer || target?.body.kind !== 'message') {
    return false
  }
  input.returnToComposer(itemId, target.body.blocks)
  return true
}
