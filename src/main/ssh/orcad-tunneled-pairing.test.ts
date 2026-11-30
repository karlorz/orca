import { describe, expect, it } from 'vitest'
import { encodePairingOffer, parsePairingCode } from '../../shared/remote-runtime/pairing/pairing'
import { PAIRING_OFFER_VERSION } from '../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { ServeReadiness } from '../server/serve-readiness'
import { tunneledOrcadPairingCode } from '../managed-server/lifecycle/orcad-tunneled-pairing'

function readiness(endpoint = 'ws://[::1]:6768/runtime?mode=paired#fragment'): ServeReadiness {
  return {
    runtimeId: 'runtime-1',
    boundEndpoint: 'ws://127.0.0.1:6768',
    advertisedEndpoint: null,
    managedWslCliReconciliation: 'settled',
    pairing: {
      available: true,
      url: encodePairingOffer({
        v: PAIRING_OFFER_VERSION,
        endpoint,
        deviceToken: 'device-token',
        publicKeyB64: 'public-key',
        pairedDeviceId: 'device-1'
      }),
      endpoint,
      deviceId: 'device-1',
      webClientUrl: null,
      scope: 'runtime',
      qr: null
    }
  }
}

describe('tunneledOrcadPairingCode', () => {
  it('rewrites only the endpoint authority for the local tunnel', () => {
    const rewritten = parsePairingCode(tunneledOrcadPairingCode(readiness(), 46_768))

    expect(rewritten).toEqual({
      v: PAIRING_OFFER_VERSION,
      endpoint: 'ws://127.0.0.1:46768/runtime?mode=paired#fragment',
      deviceToken: 'device-token',
      publicKeyB64: 'public-key',
      pairedDeviceId: 'device-1'
    })
  })

  it('rewrites a public advertised endpoint onto the SSH local forward', () => {
    const rewritten = parsePairingCode(
      tunneledOrcadPairingCode(readiness('wss://runtime.example.com/runtime'), 46_768)
    )
    expect(rewritten?.endpoint).toBe('ws://127.0.0.1:46768/runtime')
  })

  it('keeps an enrolled offer when startup no longer offers pairing', () => {
    const previous = readiness('wss://runtime.example.com/runtime')
    if (!previous.pairing.available) {
      throw new Error('Expected fixture pairing offer')
    }
    const pairedOffer = parsePairingCode(previous.pairing.url)
    const current: ServeReadiness = {
      ...previous,
      pairing: { available: false, reason: 'disabled_by_operator', guidance: 'disabled' }
    }
    const rewritten = parsePairingCode(tunneledOrcadPairingCode(current, 46_768, pairedOffer))
    expect(rewritten).toEqual({ ...pairedOffer, endpoint: 'ws://127.0.0.1:46768/runtime' })
  })

  it('refuses a non-WebSocket offer', () => {
    expect(() =>
      tunneledOrcadPairingCode(readiness('https://runtime.example.com'), 46_768)
    ).toThrow('not a WebSocket URL')
  })
})
