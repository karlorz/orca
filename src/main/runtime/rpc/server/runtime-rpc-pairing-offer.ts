import type { RuntimeDeviceGrant } from '../callers/rpc-method-permission'
import type { DeviceScope } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TokenDeviceEntry } from './pairing/device-entry'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { PAIRING_OFFER_VERSION } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { RuntimePairingReach } from '../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import { resolveAdvertisedPairingEndpoint } from './pairing/network/pairing-endpoint'
import type { RuntimeHostDescriptor } from '../../../../shared/remote-runtime/host-status/runtime-host-descriptor'
import {
  createWebClientUrl,
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type PairingOfferUnavailable
} from './runtime-rpc-pairing-types'

export type CreatePairingOfferArgs = {
  address?: string | null
  name?: string
  rotate?: boolean
  scope?: DeviceScope
  // Persist local-only policy on grants so reconnect cannot expose every interface; other callers default to network reach (STA-2370).
  reach?: RuntimePairingReach
  // Grant administrative permissions only at pairing, never as later device upgrades.
  grants?: readonly RuntimeDeviceGrant[]
  // Desktop UI only; absent keeps headless offers valid until scanned.
  offerTtlMs?: number
  // The paired client whose terminal asked; revoking it revokes the offer and whoever paired with it.
  createdByDeviceId?: string
}

export type PairingOfferResult =
  | PairingOfferUnavailable
  | {
      available: true
      pairingUrl: string
      endpoint: string
      deviceId: string
      webClientUrl: string | null
      offerExpiresAt: number | null
    }

export type PairingOfferRegistry = {
  listDevices(options: { fresh: true }): readonly { deviceId: string }[]
  rotatePendingDevice(
    name: string,
    scope: DeviceScope,
    pairingReach: RuntimePairingReach,
    grants: readonly RuntimeDeviceGrant[],
    options: { offerTtlMs?: number; createdByDeviceId?: string }
  ): TokenDeviceEntry
  getOrCreatePendingDevice(
    name: string,
    scope: DeviceScope,
    pairingReach: RuntimePairingReach,
    grants: readonly RuntimeDeviceGrant[],
    options: { offerTtlMs?: number; createdByDeviceId?: string }
  ): TokenDeviceEntry
}

export type PairingOfferHost = {
  pairingInitializationFailure: PairingOfferUnavailable | null
  getWebSocketEndpoint: () => string | null
  deviceRegistry: PairingOfferRegistry | null
  getE2EEPublicKey: () => string | null
  hostDescriptor: RuntimeHostDescriptor | null
  webClientRoot: string | undefined
}

export function createRuntimePairingOffer(
  host: PairingOfferHost,
  args: CreatePairingOfferArgs
): PairingOfferResult {
  if (host.pairingInitializationFailure) {
    return host.pairingInitializationFailure
  }
  const rawEndpoint = host.getWebSocketEndpoint()
  if (!rawEndpoint) {
    return pairingUnavailable(
      'websocket_unavailable',
      'WebSocket pairing is unavailable. Inspect preceding runtime errors and choose an unused --port if the listener failed.'
    )
  }
  if (!host.deviceRegistry) {
    return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
  }
  const publicKeyB64 = host.getE2EEPublicKey()
  if (!publicKeyB64) {
    return pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
  }

  const advertised = resolveAdvertisedPairingEndpoint(rawEndpoint, args.address)
  if (!advertised.ok) {
    return pairingUnavailable(advertised.reason, advertised.guidance)
  }
  // Network and Relay preparation can yield. Check the creator at the synchronous mint boundary.
  if (
    args.createdByDeviceId &&
    !host.deviceRegistry
      .listDevices({ fresh: true })
      .some((d) => d.deviceId === args.createdByDeviceId)
  ) {
    return pairingUnavailable('revoked', 'The device that requested this pairing was revoked.')
  }
  const endpoint = advertised.endpoint
  const deviceName = args.name ?? `CLI ${new Date().toLocaleDateString()}`
  const scope = args.scope ?? 'runtime'
  let device: TokenDeviceEntry
  try {
    const argsList = [
      deviceName,
      scope,
      args.reach ?? 'network',
      args.grants ?? [],
      { offerTtlMs: args.offerTtlMs, createdByDeviceId: args.createdByDeviceId }
    ] as const
    device = args.rotate
      ? host.deviceRegistry.rotatePendingDevice(...argsList)
      : host.deviceRegistry.getOrCreatePendingDevice(...argsList)
  } catch (error) {
    console.error('[runtime] Failed to persist pairing credential:', error)
    return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
  }
  const pairingUrl = encodePairingOffer({
    v: PAIRING_OFFER_VERSION,
    endpoint,
    deviceToken: device.token,
    publicKeyB64,
    pairedDeviceId: device.deviceId,
    scope,
    ...(host.hostDescriptor && scope === 'runtime' ? { hostDescriptor: host.hostDescriptor } : {})
  })
  return {
    available: true,
    pairingUrl,
    endpoint,
    deviceId: device.deviceId,
    webClientUrl:
      host.webClientRoot && scope === 'runtime' ? createWebClientUrl(endpoint, pairingUrl) : null,
    offerExpiresAt: device.offerExpiresAt ?? null
  }
}
