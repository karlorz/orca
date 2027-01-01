import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { AgentSessionControlReceiptSchema, type AgentSessionControlTarget } from '../../../shared/agent-session-bound-control'
import { agentSessionMessagePayload } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../../acp/session/acp-structured-session-adapter'
import type { AcpStructuredLaunch } from '../../acp/launch/acp-structured-launch-resolution'
import { GROK_CONFIG_OPTIONS } from '../../acp/acp-structured-adapter.test-support'
import { FakeAcpChild } from '../../acp/process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../acp/process/testing/acp-scripted-agent.test-support'
import { StructuredAgentSessionAdapterRouter } from './providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from './providers/structured-agent-registry'
import type { StructuredAgentSessionHost } from './host/structured-agent-session-host'
import { attachParamsForRecord } from './acquisition/structured-agent-session-attach'
import { createQueuedMessageTestRig } from './host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage,
  hostTestOperationId
} from './host/testing/structured-agent-session-host-test-data.test-fixture'

export const BOUND_CALLER = { callerKey: 'bound-client' }
export const OTHER_CALLER = { callerKey: 'other-bound-client' }
export const BOUND_NATIVE = 'native-grok-1'
export const PROMPT_METHOD = 'session/prompt'
export const CANCEL_METHOD = 'session/cancel'

export async function openBoundControlRig() {
  const acpRoot = await mkdtemp(join(tmpdir(), 'orca-bound-acp-'))
  const spec = acpLaunchSpecFor('grok')
  if (!spec) {
    throw new Error('Grok launch spec is not registered')
  }
  const agentsList: AcpScriptedAgent[] = []
  const repliedPrompts = new Set<string | number>()
  let nextNativeId = BOUND_NATIVE
  let host: StructuredAgentSessionHost | undefined

  const launch = async (): Promise<AcpStructuredLaunch> => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: spec.args({ fullAccess: false, pluginDirs: [] }),
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  })

  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    next.on('initialize', (frame) =>
      next.reply(frame, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true }
      })
    )
    next.on('session/new', (frame) =>
      next.reply(frame, { sessionId: nextNativeId, configOptions: GROK_CONFIG_OPTIONS })
    )
    next.on('session/load', (frame) =>
      next.reply(frame, { configOptions: GROK_CONFIG_OPTIONS })
    )
    next.on('session/set_config_option', (frame) => {
      const params = frame.params as { configId?: string; value?: string } | undefined
      const configOptions = GROK_CONFIG_OPTIONS.map((option) =>
        option.id === params?.configId
          ? { ...option, currentValue: params.value ?? option.currentValue }
          : option
      )
      next.reply(frame, { configOptions })
    })
    next.on('_x.ai/subagent/cancel', (frame) =>
      next.fail(frame, -32602, 'Invalid params', 'invalid params: missing field `subagentId`')
    )
    next.on('_x.ai/task/kill', (frame) =>
      next.fail(frame, -32602, 'Invalid params', 'invalid params: missing field `sessionId`')
    )
    if (spec.permissionModeConfig) {
      next.confirmConfigOptions(GROK_CONFIG_OPTIONS)
    }
    agentsList.push(next)
    return next
  }

  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: join(acpRoot, 'acp-data'),
    readProcessStartTime: async () => 1,
    stopGraceMs: 2_000,
    connect: (l, o) => new FakeAcpChild(l, o, makeAgent()),
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'grok',
      agent: 'grok',
      providerHandle: undefined,
      accountHome: { variable: 'GROK_HOME', path: join(acpRoot, 'grok-home') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host

  const promptFrames = () =>
    agentsList.flatMap((a) => a.frames.filter((f) => f.method === PROMPT_METHOD))
  const cancelFrames = () =>
    agentsList.flatMap((a) => a.frames.filter((f) => f.method === CANCEL_METHOD))

  const replyPromptById = (id: string | number, stopReason: 'end_turn' | 'cancelled' = 'end_turn') => {
    for (const a of agentsList) {
      const frame = a.frames.find((f) => f.method === PROMPT_METHOD && f.id === id)
      if (frame && !repliedPrompts.has(id)) {
        repliedPrompts.add(id)
        a.reply(frame, { stopReason })
        return true
      }
    }
    return false
  }

  const answerOldestUnansweredPrompt = async (
    stopReason: 'end_turn' | 'cancelled' = 'end_turn'
  ): Promise<boolean> => {
    const open = promptFrames().filter(
      (f) => f.id !== undefined && f.id !== null && !repliedPrompts.has(f.id)
    )
    if (!open.length) {
      return false
    }
    const id = open[0]!.id
    if (id === undefined || id === null) {
      return false
    }
    return replyPromptById(id, stopReason)
  }

  const readTargetNow = async (nativeSessionId: string = BOUND_NATIVE) => {
    const result = await host!.controlTarget({ provider: 'grok', nativeSessionId })
    return result.supported ? result : null
  }

  const waitUntilFollowUpReady = async (nativeSessionId: string = BOUND_NATIVE) => {
    await vi.waitFor(
      async () => {
        const current = await readTargetNow(nativeSessionId)
        if (!current || !current.canFollowUp) {
          throw new Error('ACP child not yet ready for bound follow-up')
        }
      },
      { timeout: 15_000, interval: 20 }
    )
  }

  const ensureFollowUpReady = async (nativeId: string) => {
    let quickReady = true
    await vi
      .waitFor(
        async () => {
          const current = await readTargetNow(nativeId)
          if (!current || !current.canFollowUp) {
            throw new Error('not ready yet')
          }
        },
        { timeout: 1_500, interval: 25 }
      )
      .catch(() => {
        quickReady = false
      })
    if (!quickReady) {
      const before = promptFrames().length
      const boot = rig.send('bootstrap-turn')
      await boot.result
      await eventually(async () => {
        if (promptFrames().length < before + 1) {
          throw new Error('bootstrap prompt frame not yet written')
        }
        await answerOldestUnansweredPrompt('end_turn')
      })
    }
    await waitUntilFollowUpReady(nativeId)
  }
  await ensureFollowUpReady(BOUND_NATIVE)

  return {
    // Real SQLite/journal persistence directory owned by the inner queued-message rig.
    root: rig.root,
    persistenceRoot: rig.root,
    acpRoot,
    get host() {
      return rig.host
    },
    get store() {
      return rig.store
    },
    rig,
    adapter,
    router,
    agents,
    agentsList,
    caller: BOUND_CALLER,
    promptFrames,
    cancelFrames,
    setNextNativeId: (id: string) => {
      nextNativeId = id
    },
    currentScriptedAgent: () => {
      const a = agentsList[agentsList.length - 1]
      if (!a) {
        throw new Error('no ACP scripted agent spawned')
      }
      return a
    },
    controlResult: (nativeSessionId: string = BOUND_NATIVE) =>
      host!.controlTarget({ provider: 'grok', nativeSessionId }),
    target: async () => {
      const result = await readTargetNow()
      if (!result) {
        throw new Error('Expected supported control target')
      }
      return result.target
    },
    session: () => host!.collaboratorsForTests().sessions.get(HOST_TEST_SESSION),
    startRealTurn: async (text = 'start real turn') => {
      const before = promptFrames().length
      const sent = rig.send(text)
      await sent.result
      await eventually(async () => {
        if (promptFrames().length < before + 1) {
          throw new Error('prompt frame not yet written')
        }
      })
      const frames = promptFrames()
      const last = frames[frames.length - 1]!
      const id = last.id
      if (id === undefined || id === null) {
        throw new Error('prompt frame has no request id')
      }
      return { id, sendId: sent.id }
    },
    finishRealTurn: async (
      id: string | number,
      stopReason: 'end_turn' | 'cancelled' = 'end_turn'
    ) => {
      replyPromptById(id, stopReason)
      await eventually(async () => {
        const current = await readTargetNow()
        if (!current || current.target.turnId !== null) {
          throw new Error('turn still active')
        }
      })
    },
    answerOldestUnansweredPrompt,
    crashRestartFromDisk: async () => {
      // Genuine close of journal SQL database, reopen from disk, and fresh host runtime on same files.
      await rig.crashRestartHostFromDisk()
      host = rig.host
    },
    completeTurnOutsideLane: async (
      id: string | number,
      stopReason: 'end_turn' | 'cancelled' = 'end_turn'
    ) => {
      // Synthetic transport reply plus direct adapter binding observation (never touches host serialize lane).
      replyPromptById(id, stopReason)
      await vi.waitFor(
        () => {
          const binding = adapter.controlBinding(HOST_TEST_SESSION)
          if (!binding || binding.turnId !== null) {
            throw new Error('adapter turn still active after provider end reply')
          }
        },
        { timeout: 5_000, interval: 20 }
      )
    },
    reopenRealChild: async (nativeSessionId?: string) => {
      const record = host!.deps.store.getRecord(HOST_TEST_SESSION)
      if (!record) {
        throw new Error('missing session record before reopen')
      }
      const oldTarget = await readTargetNow()
      await router.closeSession(HOST_TEST_SESSION)
      if (nativeSessionId) {
        nextNativeId = nativeSessionId
      }
      const attached = await host!.attach(
        BOUND_CALLER,
        attachParamsForRecord(
          {
            sessionId: record.sessionId,
            location: record.location,
            provider: record.provider,
            accountHome: record.accountHome
          },
          {
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: record.lease.runtimeFence
          }
        )
      )
      if (!attached.ok) {
        throw new Error(`reopen attach refused: ${attached.refusal.code}`)
      }
      const lookupNative = nativeSessionId ?? BOUND_NATIVE
      await ensureFollowUpReady(lookupNative)
      const result = await host!.controlTarget({ provider: 'grok', nativeSessionId: lookupNative })
      if (!result.supported) {
        throw new Error(`reopened target unsupported: ${result.reason}`)
      }
      return { previousTarget: oldTarget?.target ?? null, target: result.target }
    },
    dispose: async () => {
      try {
        for (const a of agentsList) {
          a.close()
        }
        await router.closeAll()
      } finally {
        try {
          await rig.dispose()
        } finally {
          await rm(acpRoot, { recursive: true, force: true })
        }
      }
    }
  }
}

export function controlReceiptOf(value: unknown) {
  if (!value || typeof value !== 'object' || !('controlReceipt' in value)) {
    return undefined
  }
  const parsed = AgentSessionControlReceiptSchema.safeParse(
    (value as { controlReceipt?: unknown }).controlReceipt
  )
  return parsed.success ? parsed.data : undefined
}

export function boundSend(target: AgentSessionControlTarget, text = 'follow-up') {
  const body = hostTestMessage(text)
  const fields = { body: agentSessionMessagePayload(body), expectedControlTarget: target }
  return {
    body,
    expectedControlTarget: target,
    envelope: {
      sessionId: target.sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: target.runtimeFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId: target.sessionId,
        fields
      })
    }
  }
}

export function boundStop(target: AgentSessionControlTarget) {
  const turn = target.turnId === null ? {} : { turnId: target.turnId }
  const fields = { ...turn, expectedControlTarget: target }
  return {
    ...turn,
    expectedControlTarget: target,
    envelope: {
      sessionId: target.sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: target.runtimeFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.cancel',
        sessionId: target.sessionId,
        fields
      })
    }
  }
}
