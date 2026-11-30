import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeviceRegistry } from './rpc/server/pairing/device-registry'
import { OrcaRuntimeRpcServer } from './rpc/server/runtime-rpc'
import { createMobileRpcSurfaceRuntime } from './rpc/server/runtime-rpc-mobile-method-allowlist-fixtures'

describe('OrcaRuntimeRpcServer pet.speak mobile allowlist', () => {
  it('allows pet.speak.accepted on a mobile-scoped token', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-rpc-pet-accepted-'))
    const { runtime } = createMobileRpcSurfaceRuntime()
    const server = new OrcaRuntimeRpcServer({ runtime, userDataPath, enableWebSocket: false })
    server['deviceRegistry'] = new DeviceRegistry(userDataPath)
    const mobile = server['deviceRegistry']!.addDevice('phone', 'mobile')
    const replies: Record<string, unknown>[] = []
    await server['handleWebSocketMessage'](
      JSON.stringify({
        id: 'req_pet_speak_accepted',
        method: 'pet.speak.accepted',
        deviceToken: mobile.token,
        params: { event_id: 'ev-accepted-mobile' }
      }),
      (response) => replies.push(JSON.parse(response) as Record<string, unknown>),
      () => {}
    )
    expect(replies).toContainEqual(
      expect.objectContaining({ id: 'req_pet_speak_accepted', ok: true })
    )
  })

  it('allows pet.speak.unsubscribe on a mobile-scoped token', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-rpc-pet-speak-'))
    const { runtime } = createMobileRpcSurfaceRuntime()
    const server = new OrcaRuntimeRpcServer({ runtime, userDataPath, enableWebSocket: false })
    server['deviceRegistry'] = new DeviceRegistry(userDataPath)
    const mobile = server['deviceRegistry']!.addDevice('phone', 'mobile')
    const replies: Record<string, unknown>[] = []
    await server['handleWebSocketMessage'](
      JSON.stringify({
        id: 'req_pet_speak_unsubscribe',
        method: 'pet.speak.unsubscribe',
        deviceToken: mobile.token,
        params: { subscriptionId: 'pet-speak-conn-1-1' }
      }),
      (response) => replies.push(JSON.parse(response) as Record<string, unknown>),
      () => {}
    )
    expect(replies).toContainEqual(
      expect.objectContaining({ id: 'req_pet_speak_unsubscribe', ok: true })
    )
  })
})
