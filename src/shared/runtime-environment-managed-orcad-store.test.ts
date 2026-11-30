import './remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodePairingOffer } from './remote-runtime/pairing/pairing'
import {
  listEnvironments,
  markEnvironmentUsed,
  removeEnvironment,
  updateEnvironmentFromPairingCode
} from './remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from './remote-runtime/host-store/runtime-environment-store-records'
import {
  addManagedOrcadEnvironment,
  moveManagedOrcadLocalPort,
  recordManagedOrcadMigration,
  refreshManagedOrcadPairing,
  removeManagedOrcadEnvironment
} from './remote-runtime/host-store/runtime-environment-managed-orcad-store'
import {
  getRuntimeEnvironmentSidecarPath,
  readCurrentRuntimeEnvironmentSidecarEntry,
  writeRuntimeEnvironmentSidecarEntry
} from './remote-runtime/host-store/runtime-environment-sidecar'
import { readPersistedEnvironmentStore } from './remote-runtime/host-store/runtime-environment-store-file'
import { getPreferredPairingOffer, getRuntimeSshAccess } from './runtime-environments'
import { shippedBuildRewrite } from './remote-runtime/host-store/runtime-environment-shipped-store.test-fixture'

const deployment = {
  sshTargetId: 'ssh-1',
  sshTargetGeneration: 4,
  localPort: 46_768,
  remotePort: 6_768
}
const pairingCode = (endpoint = 'ws://127.0.0.1:46768') =>
  encodePairingOffer({
    v: 2,
    endpoint,
    deviceToken: 'private-device-token',
    publicKeyB64: Buffer.alloc(32, 1).toString('base64')
  })

describe('managed orcad environment store', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-managed-orcad-store-'))
  })
  afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

  const add = (overrides: Partial<Parameters<typeof addManagedOrcadEnvironment>[1]> = {}) =>
    addManagedOrcadEnvironment(userDataPath, {
      id: 'environment-1',
      name: 'Managed',
      pairingCode: pairingCode(),
      orcadDeployment: deployment,
      now: 100,
      ...overrides
    })

  it('keeps the deployment link out of the file shipped builds rewrite', async () => {
    const environment = await add()
    expect(environment.orcadDeployment).toEqual(deployment)
    expect(getRuntimeSshAccess(environment)).toEqual(deployment)
    const persisted = readFileSync(getEnvironmentStorePath(userDataPath), 'utf8')
    expect(persisted).not.toContain('orcadDeployment')
    expect(persisted).toContain('"connectionDependency":"ssh-tunnel"')
    expect(readFileSync(getRuntimeEnvironmentSidecarPath(userDataPath), 'utf8')).not.toContain(
      'private-device-token'
    )
  })

  it('round-trips optional listen extras on the sidecar deployment', async () => {
    const extras = {
      ...deployment,
      bindHost: '0.0.0.0',
      pairingAddress: 'wss://example.test',
      mobilePairing: true
    }
    await add({ orcadDeployment: extras })
    const [restored] = await listEnvironments(userDataPath)
    expect(restored?.orcadDeployment).toEqual(extras)
    const persisted = readPersistedEnvironmentStore(userDataPath).environments[0]!
    const sidecar = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, persisted)
    expect(sidecar?.orcadDeployment).toEqual(extras)
  })

  it('does not replace the desktop pairing with a mobile-scoped offer', async () => {
    await add()
    const mobile = encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:46768',
      deviceToken: 'mobile-device-token',
      publicKeyB64: Buffer.alloc(32, 2).toString('base64'),
      scope: 'mobile'
    })
    const after = await refreshManagedOrcadPairing(userDataPath, 'environment-1', mobile)
    expect(getPreferredPairingOffer(after).deviceToken).toBe('private-device-token')
  })

  it('survives a downgraded build rewriting orca-environments.json', async () => {
    await add()
    shippedBuildRewrite(userDataPath, (environments) => {
      environments[0]!.lastUsedAt = 500
    })
    const [restored] = await listEnvironments(userDataPath)
    expect(restored?.orcadDeployment).toEqual(deployment)
    expect(restored?.lastUsedAt).toBe(500)
  })

  it('drops the link when a downgraded build re-pairs the server elsewhere', async () => {
    await add()
    shippedBuildRewrite(userDataPath, (environments) => {
      environments[0]!.pairingRevision = 200
    })
    expect((await listEnvironments(userDataPath))[0]?.orcadDeployment).toBeUndefined()
  })

  it('refuses a pairing that does not point at the deployment tunnel', async () => {
    await expect(add({ pairingCode: pairingCode('ws://127.0.0.1:1234') })).rejects.toThrow(
      'does not point at its SSH tunnel'
    )
    await expect(add({ pairingCode: pairingCode('wss://server.example') })).rejects.toThrow()
    expect(await listEnvironments(userDataPath)).toEqual([])
  })

  it('refuses duplicate ids and names', async () => {
    await add()
    await expect(add({ name: 'Other' })).rejects.toThrow('already exists')
    await expect(add({ id: 'environment-2' })).rejects.toThrow('already exists')
  })

  it('keeps a managed server from being removed or re-paired outside its lifecycle', async () => {
    await add()
    await expect(removeEnvironment(userDataPath, 'Managed')).rejects.toThrow(
      'Orca runs this server on an SSH host for you'
    )
    await expect(
      updateEnvironmentFromPairingCode(userDataPath, 'Managed', { pairingCode: pairingCode() })
    ).rejects.toThrow('Orca runs this server on an SSH host for you')
    expect(await listEnvironments(userDataPath)).toHaveLength(1)
  })

  it('removes the server and its deployment record together once it is unlinked', async () => {
    await add()
    await removeManagedOrcadEnvironment(userDataPath, 'environment-1')
    expect(await listEnvironments(userDataPath)).toEqual([])
    expect(readFileSync(getRuntimeEnvironmentSidecarPath(userDataPath), 'utf8')).not.toContain(
      'environment-1'
    )
  })

  it('leaves an unchanged pairing alone and re-binds the link when the offer rotates', async () => {
    const environment = await add()
    expect(await refreshManagedOrcadPairing(userDataPath, 'environment-1', pairingCode())).toEqual(
      environment
    )
    const rotated = encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:46768',
      deviceToken: 'rotated-token',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64')
    })
    const refreshed = await refreshManagedOrcadPairing(userDataPath, 'environment-1', rotated, 500)
    expect(refreshed.endpoints[0]?.deviceToken).toBe('rotated-token')
    expect(refreshed.pairingRevision).toBe(500)
    expect(refreshed.orcadDeployment).toEqual(deployment)
    await expect(
      refreshManagedOrcadPairing(userDataPath, 'environment-1', pairingCode('ws://127.0.0.1:1'))
    ).rejects.toThrow('does not point at its SSH tunnel')
  })

  it('keeps the deployment link when a re-pair stops between its sidecar and store writes', async () => {
    await add()
    const store = readPersistedEnvironmentStore(userDataPath)
    const existing = store.environments[0]!
    const entry = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, existing)!
    const { binding: _binding, ...state } = entry
    // The first write of a refresh, then a store that landed on the new pairing revision.
    writeRuntimeEnvironmentSidecarEntry(userDataPath, store.environments, existing, state, {
      ...existing,
      pairingRevision: 500
    })
    expect(
      (await listEnvironments(userDataPath))[0]?.orcadDeployment,
      'store not yet written'
    ).toEqual(deployment)
    shippedBuildRewrite(userDataPath, (environments) => {
      environments[0]!.pairingRevision = 500
    })
    expect((await listEnvironments(userDataPath))[0]?.orcadDeployment, 'store written').toEqual(
      deployment
    )
  })

  it('keeps a moved tunnel port consistent at every point of its two-file write', async () => {
    const before = await add()
    const store = readPersistedEnvironmentStore(userDataPath)
    const existing = store.environments[0]!
    const { binding: _binding, ...state } = readCurrentRuntimeEnvironmentSidecarEntry(
      userDataPath,
      existing
    )!
    const movedEndpoint = { ...existing.endpoints[0]!, endpoint: 'ws://127.0.0.1:50001/' }
    const next = { ...existing, pairingRevision: 500, endpoints: [movedEndpoint] }
    // The first write of a move, then a store that landed on the moved endpoint.
    writeRuntimeEnvironmentSidecarEntry(userDataPath, store.environments, existing, state, next)
    expect(
      (await listEnvironments(userDataPath))[0]?.orcadDeployment,
      'store not yet written'
    ).toEqual(deployment)
    shippedBuildRewrite(userDataPath, (environments) => {
      environments[0] = next
    })
    expect((await listEnvironments(userDataPath))[0]?.orcadDeployment, 'store written').toEqual({
      ...deployment,
      localPort: 50_001
    })

    const moved = await moveManagedOrcadLocalPort(userDataPath, 'environment-1', 50_002, 600)
    expect(moved.orcadDeployment).toEqual({ ...deployment, localPort: 50_002 })
    expect(moved.endpoints[0]?.deviceToken).toBe(before.endpoints[0]?.deviceToken)
    expect((await listEnvironments(userDataPath))[0]).toEqual(moved)
  })

  it('keeps the re-paired device identity when a reply from the previous pairing lands late', async () => {
    const offer = (deviceToken: string, pairedDeviceId: string) =>
      encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:46768',
        deviceToken,
        publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
        pairedDeviceId
      })
    await add({ pairingCode: offer('token-old', 'device-old') })
    const repaired = await refreshManagedOrcadPairing(
      userDataPath,
      'environment-1',
      offer('token-new', 'device-new'),
      500
    )
    expect(repaired).toMatchObject({ pairedDeviceId: 'device-new', pairingRevision: 500 })

    // A status reply authenticated with the old token finishes after the re-pair.
    await markEnvironmentUsed(userDataPath, 'environment-1', {
      pairedDeviceId: 'device-old',
      pairingDeviceToken: 'token-old',
      now: 600
    })
    const after = (await listEnvironments(userDataPath))[0]
    expect(after?.pairedDeviceId).toBe('device-new')
    expect(after?.endpoints[0]?.deviceToken).toBe('token-new')
    expect(after?.orcadDeployment).toEqual(deployment)
  })

  it('keeps the latest migration mark and never moves it back, across a downgrade rewrite and a re-pair', async () => {
    await add()
    await recordManagedOrcadMigration(userDataPath, 'environment-1', '2026-02-01T00:00:00.000Z')
    await recordManagedOrcadMigration(userDataPath, 'environment-1', '2026-03-01T00:00:00.000Z')
    await recordManagedOrcadMigration(userDataPath, 'environment-1', '2026-02-15T00:00:00.000Z')
    shippedBuildRewrite(userDataPath, (environments) => {
      environments[0]!.lastUsedAt = 900
    })
    expect((await listEnvironments(userDataPath))[0]?.orcadMigratedAt).toBe(
      '2026-03-01T00:00:00.000Z'
    )
    const rotated = encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:46768',
      deviceToken: 'rotated-token',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64')
    })
    expect(
      (await refreshManagedOrcadPairing(userDataPath, 'environment-1', rotated, 500))
        .orcadMigratedAt
    ).toBe('2026-03-01T00:00:00.000Z')
  })
})
