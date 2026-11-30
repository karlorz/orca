// Crosses CLI and desktop compiler roots; Vitest owns this real E2EE integration.
import { AGENT_SESSION_BOUND_CONTROL_CAPABILITY } from '../../../src/shared/agent-session-bound-control'
import { SKILL_INSTALL_RESULT_V2_CAPABILITY } from '../../../src/shared/skills/capabilities/skill-install-capability'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { encodePairingOffer } from '../../../src/shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { RuntimeStatus } from '../../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  generateKeyPair,
  publicKeyToBase64
} from '../../../src/shared/remote-runtime/e2ee/node/e2ee-crypto'
import { E2EEChannel } from '../../../src/main/runtime/rpc/mobile/e2ee/e2ee-channel'
import { useInlineEnvironmentStoreForCli } from '../../../src/shared/remote-runtime/host-store/runtime-environment-store-execution'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { launchOrcaApp } from '../../../src/cli/runtime/launch'
import { addEnvironmentFromPairingCode } from '../../../src/cli/runtime/pairing/environments'
import { RuntimeClientError } from '../../../src/cli/runtime/connection/types'
import {
  AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY,
  AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  RUNTIME_PROTOCOL_VERSION,
  SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY
} from '../../../src/shared/protocol-version'
import {
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY
} from '../../../src/shared/terminal/quick-commands/terminal-quick-command-capabilities'
import { AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY } from '../../../src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability'

vi.mock('../../../src/cli/runtime/launch', () => ({
  launchOrcaApp: vi.fn()
}))

type TestRuntime = {
  endpoint: string
  publicKeyB64: string
  deviceToken: string
  authFrames: Record<string, unknown>[]
  requestMethods: string[]
  connectionCount: () => number
  close: () => Promise<void>
}

beforeAll(() => useInlineEnvironmentStoreForCli())

describe('CLI remote WebSocket transport', () => {
  const servers: TestRuntime[] = []

  afterEach(async () => {
    vi.mocked(launchOrcaApp).mockClear()
    await Promise.all(servers.splice(0).map((server) => server.close()))
  })

  it('calls a remote runtime through a mobile pairing offer', async () => {
    const runtime = await startTestRuntime('runtime-ws-1')
    servers.push(runtime)

    const pairingUrl = encodePairingOffer({
      v: 2,
      endpoint: runtime.endpoint,
      deviceToken: runtime.deviceToken,
      publicKeyB64: runtime.publicKeyB64
    })
    const client = new RuntimeClient('/tmp/unused', 5_000, pairingUrl)
    const response = await client.call<{ runtimeId: string }>('status.get')

    expect(response.ok).toBe(true)
    expect(response.result.runtimeId).toBe('runtime-ws-1')
    expect(runtime.authFrames).toContainEqual(
      expect.objectContaining({
        clientCapabilities: expect.arrayContaining([
          AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY,
          AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
          AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY,
          AGENT_SESSION_TURN_ITEM_CAPABILITY,
          SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
          SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
          AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
          SKILL_INSTALL_RESULT_V2_CAPABILITY,
          WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
          WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
          WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
          AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
          REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
          TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY,
          TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
          AGENT_LAUNCH_RUNTIME_CAPABILITY
        ])
      })
    )
  })

  it('negotiates bound control with the selected remote execution runtime without local fallback', async () => {
    const runtime = await startTestRuntime('bound-remote')
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )
    await expect(
      client.call('agentSession.controlTarget', { provider: 'grok', nativeSessionId: 'native-1' })
    ).rejects.toThrow('Unknown method')
    expect(runtime.authFrames).toContainEqual(
      expect.objectContaining({
        clientCapabilities: expect.arrayContaining([
          AGENT_SESSION_BOUND_CONTROL_CAPABILITY,
          'agent-session.structured.v1'
        ])
      })
    )
    expect(runtime.requestMethods).toContain('agentSession.controlTarget')
    expect(launchOrcaApp).not.toHaveBeenCalled()
  })

  it('rejects malformed remote pairing codes before local runtime lookup', async () => {
    const client = new RuntimeClient('/tmp/unused', 5_000, 'not-a-pairing-code')
    await expect(client.call('status.get')).rejects.toBeInstanceOf(RuntimeClientError)
    expect(launchOrcaApp).not.toHaveBeenCalled()
  })

  it('accepts a bare pairing payload as well as the orca URL wrapper', async () => {
    const runtime = await startTestRuntime('runtime-ws-2', {
      appVersion: '1.5.0',
      remoteUpdateSupport: {
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'manual-service-update-required'
      },
      capabilities: ['updater.remote-control.v1'],
      degradations: [
        {
          code: 'browser_unavailable',
          capability: 'browser.headless.v1',
          message: 'Browser automation is unavailable.'
        }
      ]
    })
    servers.push(runtime)
    const offer: PairingOffer = {
      v: 2,
      endpoint: runtime.endpoint,
      deviceToken: runtime.deviceToken,
      publicKeyB64: runtime.publicKeyB64
    }
    const pairingUrl = encodePairingOffer(offer)
    const barePayload = new URLSearchParams(pairingUrl.slice(pairingUrl.indexOf('?') + 1)).get(
      'code'
    )!

    const client = new RuntimeClient('/tmp/unused', 5_000, barePayload)
    const status = await client.getCliStatus()

    expect(status.result.app).toEqual({ running: false, pid: null })
    expect(status.result.runtime.reachable).toBe(true)
    expect(status.result.runtime.runtimeId).toBe('runtime-ws-2')
    expect(status.result.runtime).toMatchObject({
      appVersion: '1.5.0',
      remoteUpdateSupport: { automatic: false, reason: 'manual-service-update-required' },
      capabilities: ['updater.remote-control.v1'],
      degradations: [expect.objectContaining({ code: 'browser_unavailable' })]
    })
  })

  it('does not launch a local desktop app for remote-paired open', async () => {
    const runtime = await startTestRuntime('runtime-remote-headless', {
      desktopWindowStatus: 'initializing'
    })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    const status = await client.openOrca()

    expect(status.result.app.desktopWindowStatus).toBe('initializing')
    expect(launchOrcaApp).not.toHaveBeenCalled()
  })

  it('connects through a saved environment selector', async () => {
    const runtime = await startTestRuntime('runtime-env-1')
    servers.push(runtime)
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-cli-env-'))
    await addEnvironmentFromPairingCode(userDataPath, {
      name: 'remote-dev',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    })

    const client = new RuntimeClient(userDataPath, 5_000, null, 'remote-dev')
    const status = await client.getCliStatus()

    expect(status.result.app).toEqual({ running: false, pid: null })
    expect(status.result.runtime.reachable).toBe(true)
    expect(status.result.runtime.runtimeId).toBe('runtime-env-1')
  })

  it('blocks remote RPCs when the server protocol is too old', async () => {
    const runtime = await startTestRuntime('runtime-old', { runtimeProtocolVersion: 1 })
    servers.push(runtime)

    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(client.call('repo.list')).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('server is too old')
    })
    expect(runtime.connectionCount()).toBe(1)
    expect(runtime.authFrames).toHaveLength(1)
    expect(runtime.requestMethods).toEqual(['status.get'])
  })

  it('preflights and dispatches through one authenticated connection', async () => {
    const runtime = await startTestRuntime('runtime-single-auth')
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(client.call('repo.list')).rejects.toMatchObject({ code: 'method_not_found' })

    expect(runtime.connectionCount()).toBe(1)
    expect(runtime.authFrames).toHaveLength(1)
    expect(runtime.requestMethods).toEqual(['status.get', 'repo.list'])
  })

  it('blocks orchestration mutations when a remote runtime lacks the contract capability', async () => {
    const runtime = await startTestRuntime('runtime-old-orchestration', { capabilities: [] })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(client.call('orchestration.send', { subject: 'hello' })).rejects.toMatchObject({
      code: 'orchestration_migration_required',
      data: {
        reason: 'runtime_capability_missing',
        effectsApplied: false
      }
    })
  })
})

async function startTestRuntime(
  runtimeId: string,
  statusOverrides: {
    runtimeProtocolVersion?: number
    minCompatibleRuntimeClientVersion?: number
    desktopWindowStatus?: 'available' | 'openable' | 'initializing' | 'blocked'
    appVersion?: string
    remoteUpdateSupport?: {
      installMode: 'unsupported-headless-serve'
      automatic: false
      reason: 'manual-service-update-required'
    }
    capabilities?: string[]
    degradations?: RuntimeStatus['degradations']
  } = {}
): Promise<TestRuntime> {
  const serverKeyPair = generateKeyPair()
  const deviceToken = `token-${runtimeId}`
  const httpServer = createServer()
  const wss = new WebSocketServer({ server: httpServer })
  const authFrames: Record<string, unknown>[] = []
  const requestMethods: string[] = []
  let connectionCount = 0

  wss.on('connection', (ws) => {
    connectionCount += 1
    const channel = new E2EEChannel(ws, {
      serverSecretKey: serverKeyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === deviceToken
          ? {
              deviceId: 'device-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fingerprint',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onReady: (ready) => {
        authFrames.push({ clientCapabilities: ready.capabilitySource.current })
      },
      onError: (code, reason) => ws.close(code, reason)
    })
    channel.onMessage((plaintext, reply) => {
      const request = JSON.parse(plaintext) as { id: string; method: string }
      requestMethods.push(request.method)
      const response =
        request.method === 'status.get'
          ? {
              id: request.id,
              ok: true,
              result: {
                runtimeId,
                rendererGraphEpoch: 1,
                graphStatus: 'ready',
                authoritativeWindowId: null,
                desktopWindowStatus: statusOverrides.desktopWindowStatus,
                liveTabCount: 0,
                liveLeafCount: 0,
                runtimeProtocolVersion:
                  statusOverrides.runtimeProtocolVersion ?? RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion:
                  statusOverrides.minCompatibleRuntimeClientVersion ??
                  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
                appVersion: statusOverrides.appVersion,
                remoteUpdateSupport: statusOverrides.remoteUpdateSupport,
                capabilities: statusOverrides.capabilities,
                degradations: statusOverrides.degradations
              },
              _meta: { runtimeId }
            }
          : {
              id: request.id,
              ok: false,
              error: { code: 'method_not_found', message: 'Unknown method' },
              _meta: { runtimeId }
            }
      reply(JSON.stringify(response))
    })
    ws.on('message', (data) => channel.handleRawMessage(data.toString()))
    ws.on('close', () => channel.destroy())
  })

  await listen(httpServer)
  const address = httpServer.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP test server')
  }

  return {
    endpoint: `ws://127.0.0.1:${address.port}`,
    publicKeyB64: publicKeyToBase64(serverKeyPair.publicKey),
    deviceToken,
    authFrames,
    requestMethods,
    connectionCount: () => connectionCount,
    close: async () => {
      await new Promise<void>((resolve) => {
        wss.close(() => resolve())
        for (const client of wss.clients) {
          client.terminate()
        }
      })
      await closeHttpServer(httpServer)
    }
  }
}

async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}

async function closeHttpServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}
