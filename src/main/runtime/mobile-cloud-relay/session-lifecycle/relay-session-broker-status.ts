import {
  relayStatusCellUrl,
  type MobileRelayStatus
} from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type { RelaySessionBrokerOptions } from './relay-session-broker-contract'
export function publishRelayBrokerStatus(
  options: Pick<RelaySessionBrokerOptions, 'onStatus' | 'onAssignedCellActive'>,
  status: MobileRelayStatus,
  cellUrl: string | undefined
): void {
  options.onStatus(status, relayStatusCellUrl(status, cellUrl))
  if (status === 'registered' && cellUrl) {
    options.onAssignedCellActive?.(cellUrl)
  }
}
