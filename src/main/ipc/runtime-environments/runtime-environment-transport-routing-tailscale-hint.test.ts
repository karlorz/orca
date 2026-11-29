import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  generateKeyPair,
  publicKeyToBase64
} from '../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import {
  encodePairingOffer
} from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { addEnvironmentFromPairingCode } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from './requests/runtime-environment-transport-routing'
import { getRuntimeEnvironmentStatus } from './status/runtime-environment-status-probe'
import { resetSharedControlSupport } from './connections/runtime-environment-shared-control-support'

// Exercise real WebSocket failure paths: status returns ok:false while in-use calls reject.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

let userDataPath: string

async function seedEnvironment(name: string, endpoint: string): Promise<string> {
  // Use a valid key so failure occurs at socket connection, not key parsing.
  const keyPair = generateKeyPair()
  const offer: PairingOffer = {
    v: 2,
    endpoint,
    deviceToken: 'a'.repeat(48),
    publicKeyB64: publicKeyToBase64(keyPair.publicKey)
  }
  const environment = await addEnvironmentFromPairingCode(userDataPath, {
    name,
    pairingCode: encodePairingOffer(offer)
  })
  return environment.id
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-tailscale-hint-'))
})

afterEach(() => {
  resetSharedControlSupport()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('Tailscale hint on remote runtime connection failure', () => {
  it('recommends reconnecting SSH on the status probe for a loopback endpoint', async () => {
    const id = await seedEnvironment('lan-host', 'ws://127.0.0.1:9')
    const response = await getRuntimeEnvironmentStatus(userDataPath, id, 1000)
    expect(response.ok).toBe(false)
    if (response.ok === false) {
      expect(response.error.message).toContain('Reconnect the SSH host in Settings')
      expect(response.error.message).toContain('LAN or Tailscale address')
    }
  })

  it('gives tailnet-specific guidance on the status probe for a Tailscale endpoint', async () => {
    const id = await seedEnvironment('ts-host', 'ws://100.64.0.1:9')
    const response = await getRuntimeEnvironmentStatus(userDataPath, id, 800)
    expect(response.ok).toBe(false)
    if (response.ok === false) {
      expect(response.error.message).toContain('Funnel reverted to tailnet-only')
      expect(response.error.message).not.toContain('https://tailscale.com/download')
    }
  })

  it('augments the thrown error for in-use calls (the toast path)', async () => {
    const id = await seedEnvironment('lan-host', 'ws://127.0.0.1:9')
    await expect(callRuntimeEnvironment(userDataPath, id, 'files.read', {}, 1000)).rejects.toThrow(
      /Reconnect the SSH host in Settings/
    )
  })

  it('augments a subscription that fails to connect initially', async () => {
    const id = await seedEnvironment('lan-host', 'ws://127.0.0.1:9')
    await expect(
      subscribeRuntimeEnvironment(userDataPath, id, 'files.watch', {}, 1000, {
        onEvent: () => {},
        onClose: () => {}
      })
    ).rejects.toThrow(/Reconnect the SSH host in Settings/)
  })
})
