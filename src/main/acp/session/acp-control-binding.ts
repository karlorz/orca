import type { AcpStructuredSession } from './acp-structured-session-contract'

export function readAcpControlBinding(session: AcpStructuredSession | undefined) {
  return session?.spec.agent === 'grok' &&
    session?.nativeSessionId &&
    !session.ended &&
    session.journalClosed === null &&
    !session.closeRequested
    ? {
        nativeSessionId: session.nativeSessionId,
        acquisitionGeneration: session.acquisitionGeneration,
        turnId: session.lane.openTurnId,
        promptPending: session.prompts.size > 0,
        canFollowUp:
          !session.turns.running &&
          session.lane.openTurnId === null &&
          !session.turns.holdsSteers &&
          !session.turns.stopped
      }
    : null
}
