import * as childState from './children/acp-structured-child'
import type { AcpStructuredSession } from './acp-structured-session-contract'

/** One mail at a time: the host keeps later mail until a held steer settles. */
export function acpSteeringMode(
  session: Parameters<typeof childState.isAcpReadySession>[0],
  preparingMail: WeakMap<AcpStructuredSession, number>
): 'inject' | 'queue' {
  return childState.isAcpReadySession(session) &&
    session.turns.running &&
    session.turns.steersMail &&
    !session.turns.holdsSteers &&
    !preparingMail.get(session)
    ? 'inject'
    : 'queue'
}
