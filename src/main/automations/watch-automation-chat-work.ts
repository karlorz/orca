import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export function watchAutomationChatWork(observe: (sessionId: string) => void): () => void {
  let stopStatus: (() => void) | undefined
  const followHost = () => {
    stopStatus?.()
    stopStatus = getStructuredAgentSessionHost()?.subscribeStatus({
      id: 'automation-chat-auto-close',
      emit: (event) => {
        if (event.type === 'status') {
          observe(event.session.sessionId)
        } else if (event.type === 'snapshot') {
          for (const session of event.sessions) {
            observe(session.sessionId)
          }
        }
      }
    })
  }
  const stopHost = onStructuredAgentSessionHostChanged(followHost)
  followHost()
  return () => {
    stopHost()
    stopStatus?.()
  }
}
