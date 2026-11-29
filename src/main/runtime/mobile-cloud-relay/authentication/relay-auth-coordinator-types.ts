// Why a separate module: relay-auth-coordinator.ts sits at the max-lines cap once the fork's
// 4401 force-refresh remint is carried; its option and ownership shapes live here.
import type { RelayHostCloseReason } from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import type { MobileRelayStatusPublisher } from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type { RelayAccessTokenRefresh } from '../session-lifecycle/relay-session-broker-contract'
import type { RelayUnavailable } from './relay-readiness'
import type { RelayAuthContext } from './relay-auth-identity'
import type { ReadRelayAuthContextOptions } from './relay-auth-context'

export type CoordinatedRelayBroker = {
  closeNow(hostCloseReason?: RelayHostCloseReason): void
  isLive?(): boolean
  isRecovering?(): boolean
  readonly endpoint?: { cellUrl: string } | null
}

export type RelayAuthCoordinatorOptions = {
  // Fork: forceRefresh rotates the cloud session before a remint (d9cd1e2fc6).
  readContext: (options?: ReadRelayAuthContextOptions) => Promise<RelayAuthContext | null>
  hasDemand?: (context: RelayAuthContext) => boolean
  openBroker: (input: {
    context: RelayAuthContext
    isCurrent: () => boolean
    refreshAccessToken: (authOrigin?: string) => Promise<RelayAccessTokenRefresh>
  }) => Promise<CoordinatedRelayBroker>
  onStatus: MobileRelayStatusPublisher
  lingerMs?: number
  random?: () => number
}

export type RelayReadiness =
  | { ready: true; broker: CoordinatedRelayBroker }
  | ({ ready: false } & RelayUnavailable)

export type BrokerOwnership = {
  identityKey: string
  broker: CoordinatedRelayBroker | null
  valid: boolean
}
