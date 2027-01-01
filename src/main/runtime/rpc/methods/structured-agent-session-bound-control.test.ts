import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_SESSION_BOUND_CONTROL_CAPABILITY } from '../../../../shared/agent-session-bound-control'
import {
  RUNTIME_CAPABILITIES,
  type RuntimeCapability
} from '../../../../shared/remote-runtime/protocol/protocol-version'
import { AGENT_SESSION_RUNTIME_CAPABILITIES, AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentSessionMessagePayload } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { commandReceiptScope } from '../../../native-chat/agent-session-journal/writing/command-receipt-schema'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hostTestOperationId } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  clearStructuredHostStub,
  call
} from './structured-sessions/protocol/structured-agent-session-rpc.test-fixture'
import {
  BOUND_NATIVE,
  boundSend,
  boundStop,
  openBoundControlRig,
  controlReceiptOf
} from '../../../native-chat/agent-session-wire/structured-agent-session-bound-control.test-fixture'

let rig: Awaited<ReturnType<typeof openBoundControlRig>>

const RPC_CALLER_KEY = 'bound-rpc-client'

const FULL_CAPABILITIES: RuntimeCapability[] = [
  ...new Set<string>([
    ...RUNTIME_CAPABILITIES,
    ...AGENT_SESSION_RUNTIME_CAPABILITIES,
    STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
    AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
    AGENT_SESSION_BOUND_CONTROL_CAPABILITY
  ])
]

const boundClient = {
  clientId: RPC_CALLER_KEY,
  clientKind: 'runtime' as const,
  clientCapabilities: FULL_CAPABILITIES
}

const legacyOnlyClient = {
  clientId: 'legacy-rpc-client',
  clientKind: 'runtime' as const,
  clientCapabilities: FULL_CAPABILITIES.filter((c) => c !== AGENT_SESSION_BOUND_CONTROL_CAPABILITY)
}

const missingRegisteredAgentsClient = {
  clientId: 'missing-registered-agents-client',
  clientKind: 'runtime' as const,
  clientCapabilities: FULL_CAPABILITIES.filter(
    (c) => c !== STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
  )
}

beforeEach(async () => {
  rig = await openBoundControlRig()
  setStructuredAgentSessionHost(rig.host)
})

afterEach(async () => {
  clearStructuredHostStub()
  await rig.dispose()
})

describe('bound-control RPC methods through real gate, real host and real ACP adapter', () => {
  it('refuses missing bound capability before touching host or adapter on controlTarget, send and cancel', async () => {
    const target = await rig.target()
    const beforePrompts = rig.promptFrames().length
    const beforeCancels = rig.cancelFrames().length

    expect(
      await call(
        'agentSession.controlTarget',
        { provider: 'grok', nativeSessionId: target.nativeSessionId },
        legacyOnlyClient
      )
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining('structured_agent_session_unsupported') } })

    const sendRes = await call(
      'agentSession.send',
      boundSend(target, 'gated send'),
      legacyOnlyClient
    )
    expect(sendRes.ok).toBe(false)

    const cancelRes = await call(
      'agentSession.cancel',
      boundStop({ ...target, turnId: target.turnId ?? 'turn-x' }),
      legacyOnlyClient
    )
    expect(cancelRes.ok).toBe(false)

    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
  })

  it('refuses a client missing only the registered-agents capability on controlTarget, bound send and bound cancel', async () => {
    const target = await rig.target()
    const activeTarget = { ...target, turnId: target.turnId ?? 'turn-gate-check' }
    const beforePrompts = rig.promptFrames().length
    const beforeCancels = rig.cancelFrames().length

    expect(
      await call(
        'agentSession.controlTarget',
        { provider: 'grok', nativeSessionId: target.nativeSessionId },
        missingRegisteredAgentsClient
      )
    ).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('structured_agent_session_unsupported') }
    })
    expect(
      await call('agentSession.send', boundSend(target, 'gate check'), missingRegisteredAgentsClient)
    ).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('structured_agent_session_unsupported') }
    })
    expect(
      await call('agentSession.cancel', boundStop(activeTarget), missingRegisteredAgentsClient)
    ).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('structured_agent_session_unsupported') }
    })

    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
  })

  it('rejects non-grok provider, extra strict target fields and envelope mismatch without side effects', async () => {
    const target = await rig.target()
    const beforePrompts = rig.promptFrames().length

    expect(
      await call(
        'agentSession.controlTarget',
        { provider: 'codex', nativeSessionId: target.nativeSessionId },
        boundClient
      )
    ).toMatchObject({ ok: false })

    const extraField = boundSend({ ...target }, 'strict extra key')
    const badTarget = { ...extraField.expectedControlTarget, extra: true }
    const badSend = await call(
      'agentSession.send',
      { ...extraField, expectedControlTarget: badTarget },
      boundClient
    )
    expect(badSend.ok).toBe(false)

    const wrongProviderTarget = boundSend(target, 'wrong provider')
    expect(
      await call(
        'agentSession.send',
        {
          ...wrongProviderTarget,
          expectedControlTarget: { ...target, provider: 'codex' }
        },
        boundClient
      )
    ).toMatchObject({ ok: false })

    const mismatchedEnvelope = boundSend(target, 'mismatch envelope')
    expect(
      await call(
        'agentSession.send',
        {
          ...mismatchedEnvelope,
          envelope: { ...mismatchedEnvelope.envelope, expectedRuntimeFence: target.runtimeFence + 5 }
        },
        boundClient
      )
    ).toMatchObject({ ok: false })

    const missingTokenTarget: Record<string, unknown> = { ...target }
    delete missingTokenTarget.token
    expect(
      await call('agentSession.send', { ...boundSend(target), expectedControlTarget: missingTokenTarget }, boundClient)
    ).toMatchObject({ ok: false })
    expect(
      await call('agentSession.cancel', { ...boundStop(target), expectedControlTarget: { ...target, token: '' } }, boundClient)
    ).toMatchObject({ ok: false })
    expect(
      await call('agentSession.cancel', { ...boundStop({ ...target, turnId: target.turnId ?? 'turn-1' }), expectedControlTarget: { ...target, turnId: target.turnId ?? 'turn-1', provider: 'codex' } }, boundClient)
    ).toMatchObject({ ok: false })

    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  })

  it('serves controlTarget and holds bound send provider write fail-closed over RPC with correlated unconfirmed receipt and replay', async () => {
    const resolved = await call(
      'agentSession.controlTarget',
      { provider: 'grok', nativeSessionId: BOUND_NATIVE },
      boundClient
    )
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) {
      throw new Error('expected controlTarget ok')
    }
    const resolvedResult = resolved.result as {
      supported?: boolean
      target?: { nativeSessionId: string; sessionId: string }
    }
    expect(resolvedResult.supported).toBe(true)
    expect(resolvedResult.target?.nativeSessionId).not.toBe(resolvedResult.target?.sessionId)

    const target = await rig.target()
    const params = boundSend(target, 'rpc held bound follow-up')
    const beforePrompts = rig.promptFrames().length
    const sent = await call('agentSession.send', params, boundClient)
    expect(sent.ok).toBe(true)
    if (!sent.ok) {
      return
    }
    const sentResult = sent.result as {
      ok?: boolean
      value?: { submission?: { dispatchState?: string } }
    }
    expect(sentResult.ok).toBe(true)
    expect(controlReceiptOf(sentResult.value)?.clientOperationId).toBe(
      params.envelope.clientOperationId
    )
    expect(controlReceiptOf(sentResult.value)?.target).toEqual(target)
    expect(controlReceiptOf(sentResult.value)?.state).toBe('unconfirmed')
    expect(sentResult.value?.submission?.dispatchState).toBe('rejected')
    expect(rig.promptFrames()).toHaveLength(beforePrompts)

    const replay = await call('agentSession.send', params, boundClient)
    expect(replay.ok).toBe(true)
    if (replay.ok) {
      expect((replay.result as { replayed?: boolean }).replayed).toBe(true)
      expect(controlReceiptOf((replay.result as { value?: unknown }).value)?.state).toBe('unconfirmed')
    }
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  }, 20_000)

  const STRICT_SEND_OPTION_CASES: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['options', { options: { model: 'grok-4' } }],
    ['selection', { selection: { model: 'grok-4' } }],
    ['optionsAgent', { optionsAgent: 'grok' }],
    ['targetSelection', { targetSelection: { agent: 'grok' } }],
    ['usageLimitContinuationOfTurnItemId', { usageLimitContinuationOfTurnItemId: 'turn-item-123' }],
    [
      'usageLimitContinuation',
      {
        usageLimitContinuation: {
          turnItemId: 'turn-item-123',
          resetsAt: 1_800_000_000_000,
          resetFromSwitch: true
        }
      }
    ],
    ['delivery', { delivery: 'queue-if-active' }],
    ['retryUnknown', { retryUnknown: true }]
  ]

  it.each(STRICT_SEND_OPTION_CASES)(
    'refuses unsupported bound send option %s over real RPC with correct fingerprint and zero journal/ledger/provider effects',
    async (_label, extra) => {
      const target = await rig.target()
      const session = rig.session()!
      const beforePrompts = rig.promptFrames().length
      const beforeCursor = session.journal.cursor()
      const base = boundSend(target, 'rpc strict option negative')
      const fields = {
        body: agentSessionMessagePayload(base.body),
        expectedControlTarget: target,
        ...extra
      }
      const params = {
        ...base,
        ...extra,
        envelope: {
          ...base.envelope,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.send',
            sessionId: target.sessionId,
            fields
          })
        }
      }
      const clientOperationId = params.envelope.clientOperationId

      const res = await call('agentSession.send', params, boundClient)
      if (res.ok) {
        expect(res.result).toMatchObject({
          ok: false,
          refusal: { code: 'agent_session_operation_invalid' }
        })
      } else {
        // Only targetSelection may optionally be refused by pre-host provider audience gate when flag on.
        expect(_label).toBe('targetSelection')
      }

      expect(rig.promptFrames()).toHaveLength(beforePrompts)
      expect(session.journal.cursor()).toEqual(beforeCursor)
      expect(await session.journal.reads.submission(clientOperationId)).toBeNull()
      expect(rig.store.getOperationRow(RPC_CALLER_KEY, clientOperationId)).toBeNull()
      expect(
        (await rig.store.readCommandReceipt(commandReceiptScope(RPC_CALLER_KEY, 'global'), clientOperationId))
          .verdict
      ).toBe('absent')
    },
    20_000
  )

  it('performs a legal idle notRunning bound cancel over real RPC and replays its receipt with zero provider effects', async () => {
    const target = await rig.target()
    expect(target.turnId).toBeNull()
    const beforeCancels = rig.cancelFrames().length
    const params = boundStop(target)

    const res = await call('agentSession.cancel', params, boundClient)
    expect(res.ok).toBe(true)
    if (res.ok) {
      const value = (res.result as { ok?: boolean; value?: unknown }).value
      expect((res.result as { ok?: boolean }).ok).toBe(true)
      expect((value as { cancelled?: boolean }).cancelled).toBe(false)
      expect(controlReceiptOf(value)?.state).toBe('notRunning')
      expect(controlReceiptOf(value)?.clientOperationId).toBe(params.envelope.clientOperationId)
      expect(controlReceiptOf(value)?.target).toEqual(target)
    }
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)

    const replay = await call('agentSession.cancel', params, boundClient)
    expect(replay.ok).toBe(true)
    if (replay.ok) {
      expect((replay.result as { replayed?: boolean }).replayed).toBe(true)
      expect(
        controlReceiptOf((replay.result as { value?: unknown }).value)?.state
      ).toBe('notRunning')
    }
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
  }, 20_000)

  it('refuses first-run active bound Stop over real RPC with zero ledger, command receipt, journal and provider changes', async () => {
    const turn = await rig.startRealTurn('rpc active stop held')
    const target = await rig.target()
    const session = rig.session()!
    const params = boundStop(target)
    const beforeCancels = rig.cancelFrames().length
    const beforePrompts = rig.promptFrames().length
    const beforeCursor = session.journal.cursor()

    const res = await call('agentSession.cancel', params, boundClient)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.result).toMatchObject({
        ok: false,
        refusal: { code: 'agent_session_operation_invalid' }
      })
    }
    expect(
      (await rig.store.readCommandReceipt(commandReceiptScope(RPC_CALLER_KEY, 'global'), params.envelope.clientOperationId)).verdict
    ).toBe('absent')
    expect(rig.store.getOperationRow(RPC_CALLER_KEY, params.envelope.clientOperationId)).toBeNull()
    expect(session.journal.cursor()).toEqual(beforeCursor)
    expect(rig.cancelFrames()).toHaveLength(beforeCancels)
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    await rig.completeTurnOutsideLane(turn.id, 'end_turn')
  }, 20_000)

  it('keeps ordinary unbound cancel regression on real RPC without bound capability', async () => {
    const turn = await rig.startRealTurn('ordinary cancel regression turn')
    const target = await rig.target()
    expect(target.turnId).not.toBeNull()
    const turnId = target.turnId!
    const fields = { turnId }
    const legacyCancelParams = {
      turnId,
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
    const beforeCancels = rig.cancelFrames().length

    const res = await call('agentSession.cancel', legacyCancelParams, legacyOnlyClient)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect((res.result as { ok?: boolean }).ok).toBe(true)
    }
    expect(rig.cancelFrames().length).toBeGreaterThan(beforeCancels)
    if (rig.adapter.controlBinding(target.sessionId)?.turnId !== null) {
      await rig.completeTurnOutsideLane(turn.id, 'cancelled')
    }
  }, 20_000)

  it('keeps legacy send on its existing path while gating bound send', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'legacy compatibility send')
    const { expectedControlTarget: _omit, ...legacyParams } = params
    const beforePrompts = rig.promptFrames().length
    const result = await call('agentSession.send', legacyParams, legacyOnlyClient)
    expect(result.ok).toBe(true)
    await eventuallyPromptDelta(rig, beforePrompts)
    expect(rig.promptFrames()).toHaveLength(beforePrompts + 1)
  })

  it('[real RPC gate + host hold] separates provider frame zeros from durable submission/receipt/cursor writes on held send and replay', async () => {
    const journal = rig.session()?.journal
    if (!journal) throw new Error('expected live journal')
    const countMethod = (method: string) =>
      rig.agentsList.reduce((sum, a) => sum + a.frames.filter((f) => f.method === method).length, 0)
    const providerFrames = () => ({
      prompts: rig.promptFrames().length,
      cancels: rig.cancelFrames().length,
      options: countMethod('session/set_config_option'),
      modes: countMethod('session/set_mode')
    })
    const gateSnapshot = () => ({
      provider: providerFrames(),
      cursor: journal.cursor()
    })

    const beforeGate = gateSnapshot()
    const gatedTarget = await call(
      'agentSession.controlTarget',
      { provider: 'grok', nativeSessionId: BOUND_NATIVE },
      legacyOnlyClient
    )
    expect(gatedTarget).toMatchObject({ ok: false })
    const firstTarget = await rig.target()
    const gatedSend = await call(
      'agentSession.send',
      boundSend(firstTarget, 'gated rpc pre-admission refusal'),
      legacyOnlyClient
    )
    expect(gatedSend).toMatchObject({ ok: false })
    // Pre-admission capability gate refusals write zero provider frames and advance zero journal cursor.
    expect(gateSnapshot()).toEqual(beforeGate)

    // Held bound send under B1 performs performSend (persists submission/handover/rejected settlement and
    // unconfirmed receipt), so journal cursor advances; only provider write is held at zero prompt frames.
    const target = await rig.target()
    const heldParams = boundSend(target, 'held rpc send with durable receipt and replay')
    const beforeHeldProvider = providerFrames()
    const held = await call('agentSession.send', heldParams, boundClient)
    expect(held.ok).toBe(true)
    if (!held.ok) throw new Error('expected held bound send RPC ok')
    const heldResult = held.result as {
      ok?: boolean
      value?: { submission?: { dispatchState?: string } }
    }
    expect(heldResult.ok).toBe(true)
    expect(controlReceiptOf(heldResult.value)?.clientOperationId).toBe(
      heldParams.envelope.clientOperationId
    )
    expect(controlReceiptOf(heldResult.value)?.target).toEqual(target)
    expect(controlReceiptOf(heldResult.value)?.state).toBe('unconfirmed')
    expect(heldResult.value?.submission?.dispatchState).toBe('rejected')
    // Zero provider prompt, cancel, option and mode frames; durable journal cursor DID advance.
    expect(providerFrames()).toEqual(beforeHeldProvider)
    const afterFirstCursor = journal.cursor()
    expect(afterFirstCursor).not.toEqual(beforeGate.cursor)
    expect(afterFirstCursor.epoch).toBe(beforeGate.cursor.epoch)

    // Replay returns existing correlated unconfirmed receipt with no additional provider or journal effect.
    const replay = await call('agentSession.send', heldParams, boundClient)
    expect(replay.ok).toBe(true)
    if (!replay.ok) throw new Error('expected replay RPC ok')
    expect((replay.result as { replayed?: boolean }).replayed).toBe(true)
    const replayReceipt = controlReceiptOf((replay.result as { value?: unknown }).value)
    expect(replayReceipt?.state).toBe('unconfirmed')
    expect(replayReceipt?.clientOperationId).toBe(heldParams.envelope.clientOperationId)
    expect(replayReceipt?.target).toEqual(target)
    expect(providerFrames()).toEqual(beforeHeldProvider)
    expect(journal.cursor()).toEqual(afterFirstCursor)
  }, 20_000)

})
