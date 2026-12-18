import {
  RelayHostChallengeMessageSchema,
  RelayHostHelloAckMessageSchema,
  type RelayHostHelloAckMessage
} from './relay-control-protocol'
import { proveRelayHostChallenge } from './relay-control-challenge'
import type { RelayControlClientOptions } from './relay-control-client-options'
import type { RelayControlLiveness } from './relay-control-liveness'

export type RelayControlProofHost = {
  options: RelayControlClientOptions
  relayOrigin: string
  socket: { send: (data: string) => void } | null
  failProtocol: (reason: string | Error) => void
  closeNow: () => void
  setStateActive: () => void
  setHandshakePhase: (phase: 'awaiting-ack') => void
  liveness: Pick<RelayControlLiveness, 'start'>
  connectResolve: ((ack: RelayHostHelloAckMessage) => void) | null
  clearConnectPromise: () => void
  renewedWhileConnecting: string | null
  sendActive: (payload: Record<string, unknown>) => void
  clearRenewedWhileConnecting: () => void
}

export function handleRelayControlProofMessage(
  host: RelayControlProofHost,
  message: Record<string, unknown>
): void {
  const challenge = RelayHostChallengeMessageSchema.safeParse(message)
  if (challenge.success) {
    const proof = proveRelayHostChallenge(challenge.data, host.options, host.relayOrigin)
    if ('failure' in proof) {
      host.failProtocol(proof.failure)
      return
    }
    // Connect race: only the first path to deliver a valid challenge answers; the rest close unanswered.
    if (host.options.claimChallenge?.() === false) {
      host.closeNow()
      return
    }
    host.socket?.send(
      JSON.stringify({
        type: 'host-challenge-ack',
        challengeId: challenge.data.challengeId,
        proofB64: proof.proofB64
      })
    )
    host.setHandshakePhase('awaiting-ack')
    return
  }
  const ack = RelayHostHelloAckMessageSchema.safeParse(message)
  if (!ack.success) {
    host.failProtocol('invalid host proof message')
    return
  }
  host.setStateActive()
  host.liveness.start()
  host.connectResolve?.(ack.data)
  host.clearConnectPromise()
  if (host.renewedWhileConnecting) {
    host.sendActive({ type: 'auth-refresh', relayJwt: host.renewedWhileConnecting })
    host.clearRenewedWhileConnecting()
  }
}
