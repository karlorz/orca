import type { RelayRecoveryLog } from '../../diagnostics/connection/mobile-relay-recovery-log'
import { logRelayDialFailure } from '../../diagnostics/connection/mobile-relay-diagnostic-log'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { relayDialCandidates } from './mobile-relay-credential-selection'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { ConnectionState } from '../connection/connection-state'
import { suspendRelayIfStillConnected } from '../connection/mobile-relay-replacement'

export function onActiveFailure(
  logical: StableLogicalRpcClient,
  controller: RelayReconnectController,
  state: ConnectionState,
  bundle: MobileRelayCredentialBundle | null
): void {
  if (
    controller.needsRecovery(state) &&
    logical.getActivePath() === 'relay' &&
    bundle &&
    controller.hasDialableCredential(...relayDialCandidates(bundle))
  ) {
    logical.setRecoveryPath('relay')
  }
}

export function clearIfCredentialBlocked(
  logical: StableLogicalRpcClient,
  controller: RelayReconnectController
): void {
  if (controller.blocksUntilFreshCredential()) {
    logical.setRecoveryPath(null)
  }
}

export function reportActiveRelayFailure(
  logical: StableLogicalRpcClient,
  controller: RelayReconnectController,
  state: ConnectionState,
  bundle: MobileRelayCredentialBundle | null,
  log: RelayRecoveryLog
): void {
  onActiveFailure(logical, controller, state, bundle)
  logRelayDialFailure(log, controller.handleStateFailure(logical, state), 'active-session')
}

/** Books a failed dial, clears a credential-blocked path, and optionally retires a suspect session. */
export function recordFailedDial(
  logical: StableLogicalRpcClient,
  controller: RelayReconnectController,
  dialed: { error: Error | null; evidence?: Error },
  options: { scheduleRetry: boolean; suspendActive: boolean }
): void {
  controller.registerFailure(dialed.error, options.scheduleRetry, dialed)
  clearIfCredentialBlocked(logical, controller)
  if (options.suspendActive) {
    suspendRelayIfStillConnected(controller, logical)
  }
}
