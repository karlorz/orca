import type { AcpAdapterRig } from './acp-structured-adapter.test-support'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
export const SESSION = 'session-timeline'
export const PROVIDER_SESSION = 'acp-session-1'

const HELLO: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello' }]
}

export function sendHello(rig: AcpAdapterRig, clientMessageId: string, fence = 1) {
  return rig.adapter.dispatch({ sessionId: SESSION, clientMessageId, body: HELLO, fence })
}

export function replyChunk(promptId: string, text: string, meta: Record<string, unknown> = {}) {
  return {
    sessionId: PROVIDER_SESSION,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    _meta: { promptId, ...meta }
  }
}

export function shellCall(promptId: string, status: 'in_progress' | 'completed') {
  return {
    sessionId: PROVIDER_SESSION,
    update: {
      sessionUpdate: status === 'in_progress' ? 'tool_call' : 'tool_call_update',
      toolCallId: 'sleep-1',
      title: 'sleep 25; echo first-done',
      kind: 'execute',
      status
    },
    _meta: { promptId }
  }
}
