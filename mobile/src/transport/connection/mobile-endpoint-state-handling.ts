import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { RelayRecoveryLog } from '../../diagnostics/connection/mobile-relay-recovery-log'
import type { DirectReturnProbe } from '../relay/mobile-direct-return-probe'
import type { MobileRelayBackgroundGrace } from '../relay/mobile-relay-background-grace'
import type { MobileRelayDirectGraceTimer } from '../relay/mobile-relay-direct-grace-timer'
import type { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import * as recoveryPresentation from '../relay/mobile-relay-recovery-presentation'
import type { ConnectionState } from './connection-state'
import type { MobileEndpointCredentialRotator } from './mobile-endpoint-credential-rotator'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'

export type EndpointStateContext = {
  logical: StableLogicalRpcClient
  relayReconnect: RelayReconnectController
  backgroundGrace: MobileRelayBackgroundGrace
  directGrace: MobileRelayDirectGraceTimer
  directProbe: DirectReturnProbe
  credentialRotator: MobileEndpointCredentialRotator
  bundle: MobileRelayCredentialBundle | null
  logRelay: RelayRecoveryLog
}

/** Reacts to a logical-connection state change: connected, or a failure while foreground or retained. */
export function handleEndpointState(context: EndpointStateContext, state: ConnectionState): void {
  const { logical, relayReconnect, backgroundGrace, directGrace } = context
  if (state === 'connected') {
    directGrace.onConnected()
    if (logical.getActivePath() !== 'relay') {
      void context.credentialRotator.rotateIfNeeded(relayReconnect.resetForDirectConnection())
    }
    context.directProbe.schedule()
    return
  }
  const foreground = backgroundGrace.isForeground()
  if (!foreground && !backgroundGrace.isRetainingHostConnection()) {
    backgroundGrace.handleStateFailure()
    return
  }
  // Why: the direct client enters reconnecting after its first failed
  // dial and may never publish disconnected while its retry loop lives.
  recoveryPresentation.reportActiveRelayFailure(
    logical,
    relayReconnect,
    state,
    context.bundle,
    context.logRelay
  )
  // Redials keep direct in connecting, which unforced recovery waits out; one timer per outage races them.
  if (foreground && logical.getActivePath() !== 'relay') {
    directGrace.arm()
  }
}
