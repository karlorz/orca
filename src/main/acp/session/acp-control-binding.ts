import type { AcpStructuredSession } from './acp-structured-session-contract'

/** Reads the already-owned Grok ACP child; never acquires or starts a session. */
export function readAcpControlBinding(session: AcpStructuredSession | undefined) {
  const nativeSessionId = session?.lane.translator.providerSessionId
  return session?.spec.agent === 'grok' &&
    nativeSessionId &&
    !session.ended &&
    session.journalClosed === null &&
    !session.closeRequested
    ? {
        nativeSessionId,
        acquisitionGeneration: session.acquisitionGeneration,
        turnId: session.lane.openTurnId,
        promptPending: session.prompts.size > 0,
        canFollowUp:
          !session.turns.running &&
          session.lane.openTurnId === null &&
          !session.turns.holdsSteers() &&
          !session.turns.stopped &&
          session.prompts.size === 0
      }
    : null
}
