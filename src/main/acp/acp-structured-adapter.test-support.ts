import { FakeAcpChild } from './process/testing/acp-scripted-connection.test-fixture'
export { FakeAcpChild, PID } from './process/testing/acp-scripted-connection.test-fixture'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { z } from 'zod'
import type { AgentChatPermissionChoice } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionLifecycleEvent } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderOpenResult } from '../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import type { AcpLaunchSpec } from './launch/acp-launch-contract'
import {
  type AcpScriptedAgent,
  tick,
  type FakeFrame
} from './process/testing/acp-scripted-agent.test-support'
import type { AcpStructuredLaunch } from './launch/acp-structured-launch-resolution'
import { AcpStructuredSessionAdapter } from './session/acp-structured-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from './session/acp-structured-session-adapter-deps'

import { SESSION, PROVIDER_SESSION } from './acp-structured-protocol.test-fixture'
export {
  SESSION,
  PROVIDER_SESSION,
  sendHello,
  replyChunk,
  shellCall
} from './acp-structured-protocol.test-fixture'
const journals = createTrackedJournalOpener()
const cleanups: (() => Promise<void>)[] = []
const roots: string[] = []

export async function closeAcpAdapterRigs(): Promise<void> {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
}

async function openAcpJournalRig() {
  const root = await mkdtemp(join(tmpdir(), 'orca-acp-control-'))
  roots.push(root)
  const journal = await journals.open({
    stateDirectory: root,
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'grok',
      providerHandle: null
    },
    now: () => 1_000
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging(SESSION))
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => deferred.close())
  return { eventSink: deferred.sink, drained: () => deferred.drained() }
}

export const GROK = acpLaunchSpecFor('grok')!
const RIG_ENV = { PATH: '/usr/bin', ORCA_PANE_KEY: 'tab-1:pane-1', ORCA_AGENT_HOOK_PORT: '1234' }

export const GROK_CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'grok-4.7',
    options: [
      { value: 'grok-4.7', name: 'Grok 4.7' },
      { value: 'grok-4.6', name: 'Grok 4.6' }
    ]
  },
  {
    id: 'reasoning_effort',
    name: 'Reasoning Effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'high', name: 'High' },
      { value: 'low', name: 'Low' }
    ]
  }
]

export type AcpAdapterRig = {
  rig: Awaited<ReturnType<typeof openAcpJournalRig>>
  adapter: AcpStructuredSessionAdapter
  child: () => FakeAcpChild
  spawned: string[]
  lifecycle: StructuredAgentSessionLifecycleEvent[]
  readonly ended: Extract<StructuredAgentSessionLifecycleEvent, { type: 'ended' }>[]
  started(): StructuredAgentSessionProviderOpenResult
  openFailure(): unknown
  settled: Parameters<NonNullable<AcpStructuredSessionAdapterDeps['onDispatchSettledLate']>>[0][]
  acquire(options?: {
    fence?: number
    onSpawned?: () => Promise<void>
    signal?: AbortSignal
    waitForStart?: boolean
    options?: Readonly<Record<string, string>>
    permissionMode?: AgentChatPermissionChoice
  }): ReturnType<AcpStructuredSessionAdapter['acquire']>
  sent(method: string): FakeFrame[]
  frame(method: string, index?: number): Promise<FakeFrame>
  settle(): Promise<void>
}

export async function openAcpAdapterRig(
  options: {
    spec?: AcpLaunchSpec
    launch?: Partial<AcpStructuredLaunch>
    initialize?: Record<string, unknown>
    script?: (agent: AcpScriptedAgent) => void
    deps?: Partial<AcpStructuredSessionAdapterDeps>
  } = {}
): Promise<AcpAdapterRig> {
  const rig = await openAcpJournalRig()
  let current: FakeAcpChild | null = null
  const spawned: string[] = []
  const lifecycle: StructuredAgentSessionLifecycleEvent[] = []
  const settled: AcpAdapterRig['settled'] = []
  let openFailure: unknown
  let opened: StructuredAgentSessionProviderOpenResult | null = null
  const startListeners = new Set<() => void>()
  const spec = options.spec ?? GROK
  // Use a scratch account folder for agents that prepare one.
  const { prepare, resolve, environment } = spec.account
  const scratch = { launchEnv: {}, stateDirectory: tmpdir() }
  const account = prepare ? environment(await resolve(scratch), {}) : {}
  const resolveLaunch: AcpStructuredSessionAdapterDeps['resolveLaunch'] =
    options.deps?.resolveLaunch ??
    (async () => ({
      spec,
      command: `/opt/bin/${spec.command}`,
      prefixArgs: [],
      args: spec.args({ fullAccess: false, pluginDirs: [] }),
      cwd: '/workspace/project',
      env: { ...RIG_ENV, ...account },
      envToDelete: [],
      fullAccess: false,
      resume: null,
      ...options.launch
    }))
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch,
    readLaunch: (identity) => resolveLaunch({ identity, spawnToken: 'recovery-read' }),
    connect: (launch, connectionOptions) => {
      spawned.push('spawn')
      const child = new FakeAcpChild(launch, connectionOptions)
      current = child
      const { agent } = child
      agent.on('_x.ai/subagent/cancel', (frame) =>
        agent.fail(frame, -32602, 'Invalid params', 'invalid params: missing field `subagentId`')
      )
      agent.on('_x.ai/task/kill', (frame) =>
        agent.fail(frame, -32602, 'Invalid params', 'invalid params: missing field `sessionId`')
      )
      agent.on('initialize', (frame) => {
        spawned.push('initialize')
        agent.reply(frame, {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
          ...options.initialize
        })
      })
      const opened = { sessionId: PROVIDER_SESSION, configOptions: GROK_CONFIG_OPTIONS }
      let configOptions = GROK_CONFIG_OPTIONS
      agent.on('session/new', (frame) => agent.reply(frame, opened))
      agent.on('session/load', (frame) =>
        agent.reply(frame, { configOptions: GROK_CONFIG_OPTIONS })
      )
      agent.on('session/set_config_option', (frame) => {
        const parsed = z.object({ configId: z.string(), value: z.string() }).parse(frame.params)
        configOptions = configOptions.map((option) =>
          option.id === parsed.configId ? { ...option, currentValue: parsed.value } : option
        )
        agent.reply(frame, { configOptions })
      })
      if (spec.permissionModeConfig) {
        agent.confirmConfigOptions(GROK_CONFIG_OPTIONS)
      }
      options.script?.(agent)
      return child
    },
    readProcessStartTime: async () => 1_700_000_000_000,
    dataDirectory: join(tmpdir(), 'orca-acp-adapter-rig'),
    onDispatchSettledLate: (settlement) => settled.push(settlement),
    mintGeneration: () => 'gen-acp',
    now: () => 5_000,
    ...options.deps,
    onEvent: (event) => {
      lifecycle.push(event)
      for (const listener of startListeners) {
        listener()
      }
      options.deps?.onEvent?.(event)
    }
  })
  cleanups.push(async () => {
    await adapter.closeSession(SESSION)
  })
  const frames = () => current?.agent.frames ?? []
  return {
    rig,
    adapter,
    child: () => {
      if (!current) {
        throw new Error('no ACP child spawned')
      }
      return current
    },
    spawned,
    lifecycle,
    get ended() {
      return lifecycle.filter((event) => event.type === 'ended')
    },
    started: () => {
      if (!opened) {
        throw new Error('ACP session has not started')
      }
      return opened
    },
    openFailure: () => openFailure,
    settled,
    acquire: async (acquireOptions = {}) => {
      openFailure = undefined
      opened = null
      const acquisition = await adapter.acquire({
        attemptId: 'attempt-1',
        identity: {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          hostId: 'local',
          agent: spec.agent,
          providerHandle: null
        },
        launch: {
          location: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: 'workspace-1',
            workspaceKind: 'folder'
          },
          accountHome: { variable: 'HOME', path: tmpdir() }
        },
        fence: acquireOptions.fence ?? 1,
        spawnToken: 'spawn-1',
        events: rig.eventSink,
        ...(acquireOptions.options ? { options: acquireOptions.options } : {}),
        ...(acquireOptions.signal ? { signal: acquireOptions.signal } : {}),
        ...(acquireOptions.permissionMode ? { permissionMode: acquireOptions.permissionMode } : {}),
        onSpawned: async () => {
          spawned.push('onSpawned')
          await acquireOptions.onSpawned?.()
        }
      })
      if (acquireOptions.waitForStart !== false) {
        try {
          opened = await adapter.open({
            sessionId: SESSION,
            fence: acquireOptions.fence ?? 1,
            acquisitionGeneration: acquisition.acquisitionGeneration,
            signal: acquireOptions.signal ?? new AbortController().signal
          })
        } catch (error) {
          openFailure = error
          await adapter.closeSession(SESSION)
        }
      }
      return acquisition
    },
    sent: (method) => frames().filter((frame) => frame.method === method),
    frame: (method, index = 0) =>
      waitFor(() => {
        const frame = frames().filter((entry) => entry.method === method)[index]
        if (!frame) {
          throw new Error(`no ${method} frame #${index} yet`)
        }
        return frame
      }),
    settle: async () => {
      for (let round = 0; round < 5; round += 1) {
        await tick()
      }
      await rig.drained()
    }
  }
}

export function waitFor<T>(assertion: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(assertion, { timeout: 2_000, interval: 5 })
}
