import { afterEach, describe, expect, it, vi } from 'vitest'
import { readAcpControlBinding } from './acp-control-binding'
import type { AcpStructuredSession } from './acp-structured-session-contract'
import { AcpStructuredTurns } from '../turns/acp-structured-turns'
import type { AcpDispatchSettlement } from '../turns/acp-turn-dispatch-contract'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionTransitionStep } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'

const PARENT = 'parent-session-1'
const PROVIDER = 'provider-1'
const GENERATION = 'acquisition-1'

function makeSession(overrides: {
  parentId?: string
  providerSessionId?: string | null
  agent?: string
  acquisitionGeneration?: string
  openTurnId?: string | null
  prompts?: number
  running?: boolean
  holdsSteers?: boolean
  stopped?: boolean
  ended?: boolean
  journalClosed?: string | null
  closeRequested?: boolean
} = {}): AcpStructuredSession {
  const prompts = new Map<string, unknown>()
  for (let i = 0; i < (overrides.prompts ?? 0); i += 1) {
    prompts.set(`p-${i}`, {})
  }
  // Method-conformant turns surface: holdsSteers is a method on AcpStructuredTurns, never a boolean.
  // If production regresses to `!session.turns.holdsSteers` (method object), idle canFollowUp turns false
  // and the positive idle tests below fail immediately.
  const turns: Pick<AcpStructuredTurns, 'running' | 'holdsSteers' | 'stopped'> = {
    running: overrides.running ?? false,
    holdsSteers: (_ownHolds = 0) => overrides.holdsSteers ?? false,
    stopped: overrides.stopped ?? false
  }
  return {
    sessionId: overrides.parentId ?? PARENT,
    spec: { agent: overrides.agent ?? 'grok' },
    acquisitionGeneration: overrides.acquisitionGeneration ?? GENERATION,
    lane: {
      translator: {
        providerSessionId:
          overrides.providerSessionId === undefined ? PROVIDER : overrides.providerSessionId
      },
      openTurnId: overrides.openTurnId ?? null
    },
    prompts,
    turns,
    ended: overrides.ended ?? false,
    journalClosed: overrides.journalClosed ?? null,
    closeRequested: overrides.closeRequested ?? false
  } as unknown as AcpStructuredSession
}

describe('readAcpControlBinding', () => {
  it('binds the live providerSessionId separately from the parent session id', () => {
    const session = makeSession({ openTurnId: 'turn-1', prompts: 1 })
    const binding = readAcpControlBinding(session)
    expect(binding).toMatchObject({
      nativeSessionId: PROVIDER,
      acquisitionGeneration: GENERATION,
      turnId: 'turn-1',
      promptPending: true,
      canFollowUp: false
    })
    expect(session.sessionId).toBe(PARENT)
    expect(binding?.nativeSessionId).not.toBe(session.sessionId)
  })

  it('tracks exact reacquire, replace and reopen identity changes', () => {
    const before = readAcpControlBinding(makeSession({ openTurnId: 'turn-1' }))
    const reacquired = readAcpControlBinding(
      makeSession({ acquisitionGeneration: 'acquisition-2', openTurnId: 'turn-2' })
    )
    expect(reacquired?.acquisitionGeneration).toBe('acquisition-2')
    expect(reacquired?.acquisitionGeneration).not.toBe(before?.acquisitionGeneration)
    expect(reacquired?.turnId).not.toBe(before?.turnId)

    const reopened = readAcpControlBinding(
      makeSession({
        providerSessionId: 'provider-2',
        acquisitionGeneration: 'acquisition-3',
        journalClosed: null
      })
    )
    expect(reopened).toMatchObject({
      nativeSessionId: 'provider-2',
      acquisitionGeneration: 'acquisition-3',
      turnId: null,
      promptPending: false,
      canFollowUp: true
    })
    expect(reopened?.nativeSessionId).not.toBe(PARENT)
    expect(reopened?.nativeSessionId).not.toBe(before?.nativeSessionId)
  })

  it('returns null for non-Grok or missing provider identity', () => {
    expect(readAcpControlBinding(makeSession({ agent: 'codex' }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ providerSessionId: null }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ providerSessionId: '' }))).toBeNull()
    expect(readAcpControlBinding(undefined)).toBeNull()
  })

  it('drops the binding after cancellation, journal close, end or disposal', () => {
    expect(readAcpControlBinding(makeSession({ openTurnId: 'turn-1' }))).not.toBeNull()
    expect(readAcpControlBinding(makeSession({ closeRequested: true }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ journalClosed: 'cancelled' }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ journalClosed: 'failed' }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ ended: true }))).toBeNull()
    expect(readAcpControlBinding(undefined)).toBeNull()
  })

  it('compares snapshot identities for stale acquisition and turn detection after replace, reopen, cancellation or disposal', () => {
    const stale = readAcpControlBinding(makeSession({ openTurnId: 'turn-1' }))
    expect(stale).toMatchObject({
      nativeSessionId: PROVIDER,
      acquisitionGeneration: GENERATION,
      turnId: 'turn-1'
    })

    // Same acquisition after its turn ends: the old turn target is stale.
    const idle = readAcpControlBinding(makeSession())
    expect(idle?.acquisitionGeneration).toBe(stale?.acquisitionGeneration)
    expect(idle?.turnId).toBeNull()
    expect(idle?.turnId).not.toBe(stale?.turnId)

    // Reacquire or replace: both the generation and turn identity move.
    const replaced = readAcpControlBinding(
      makeSession({ acquisitionGeneration: 'acquisition-2', openTurnId: 'turn-2' })
    )
    expect(replaced?.acquisitionGeneration).not.toBe(stale?.acquisitionGeneration)
    expect(replaced?.turnId).not.toBe(stale?.turnId)

    // Reopen under a new provider identity: the old native target cannot match.
    const reopened = readAcpControlBinding(
      makeSession({ providerSessionId: 'provider-2', acquisitionGeneration: 'acquisition-3' })
    )
    expect(reopened?.nativeSessionId).not.toBe(stale?.nativeSessionId)
    expect(reopened?.acquisitionGeneration).not.toBe(stale?.acquisitionGeneration)

    // Cancellation, journal close, end and disposal leave no target to match.
    expect(readAcpControlBinding(makeSession({ closeRequested: true }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ journalClosed: 'cancelled' }))).toBeNull()
    expect(readAcpControlBinding(makeSession({ ended: true }))).toBeNull()
    expect(readAcpControlBinding(undefined)).toBeNull()
  })

  it('refuses follow-up while a turn is open, running, holding steers, stopped or prompts are pending', () => {
    const pending = readAcpControlBinding(makeSession({ prompts: 1 }))
    expect(pending?.promptPending).toBe(true)
    expect(pending?.canFollowUp).toBe(false)
    expect(readAcpControlBinding(makeSession({ openTurnId: 'turn-9' }))?.canFollowUp).toBe(false)
    expect(readAcpControlBinding(makeSession({ running: true }))?.canFollowUp).toBe(false)
    expect(readAcpControlBinding(makeSession({ holdsSteers: true }))?.canFollowUp).toBe(false)
    expect(readAcpControlBinding(makeSession({ stopped: true }))?.canFollowUp).toBe(false)
    expect(readAcpControlBinding(makeSession())?.canFollowUp).toBe(true)
  })
})

describe('readAcpControlBinding method invocation contract', () => {
  it('calls holdsSteers with zero arguments so ownHolds defaults to 0', () => {
    const calls: unknown[][] = []
    const base = makeSession()
    const session = {
      ...base,
      turns: {
        running: false,
        holdsSteers: (...args: unknown[]) => {
          calls.push(args)
          return false
        },
        stopped: false
      }
    } as unknown as AcpStructuredSession
    expect(readAcpControlBinding(session)?.canFollowUp).toBe(true)
    expect(calls).toEqual([[]])

    calls.length = 0
    const holdingSession = {
      ...session,
      turns: {
        running: false,
        holdsSteers: (...args: unknown[]) => {
          calls.push(args)
          return true
        },
        stopped: false
      }
    } as unknown as AcpStructuredSession
    expect(readAcpControlBinding(holdingSession)?.canFollowUp).toBe(false)
    expect(calls).toEqual([[]])
  })
})

const REAL_PROVIDER_SESSION = 'acp-real-binding-session'

type RealBindingHarness = {
  agent: AcpScriptedAgent
  child: FakeAcpChild
  lane: AcpStructuredLane
  turns: AcpStructuredTurns
  prompts: FakeFrame[]
  steps: StructuredAgentSessionTransitionStep[]
  settlements: AcpDispatchSettlement[]
  sessionLosses: Error[]
  realSession: AcpStructuredSession
}

const realHarnesses: {
  turns: AcpStructuredTurns
  lane: AcpStructuredLane
  agent: AcpScriptedAgent
  child: FakeAcpChild
}[] = []

afterEach(async () => {
  for (const h of realHarnesses.splice(0)) {
    h.turns.end('test over')
    h.lane.dispose()
    h.agent.close()
    await h.child.close().catch(() => undefined)
  }
})

async function createRealBindingHarness(): Promise<RealBindingHarness> {
  const agent = new AcpScriptedAgent()
  const prompts: FakeFrame[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: REAL_PROVIDER_SESSION }))
  agent.on('session/prompt', (frame) => {
    // Deliberately hold the response so the real turn remains open until the test settles it.
    prompts.push(frame)
  })
  agent.on('session/cancel', () => undefined)

  const child = new FakeAcpChild(
    { command: 'grok', args: ['acp'], cwd: '/tmp' },
    { concurrentPrompts: false },
    agent
  )
  await child.start({ cwd: '/tmp', mcpServers: [] })

  const steps: StructuredAgentSessionTransitionStep[] = []
  const sink: ProviderTimelineSink = {
    tryAppendTransition: (transition) => {
      steps.push(...transition.steps)
      transition.onPublished?.()
      return { accepted: true }
    }
  }

  let clock = 1_700_000_000_000
  const settlements: AcpDispatchSettlement[] = []
  const sessionLosses: Error[] = []
  let turns!: AcpStructuredTurns

  const lane = new AcpStructuredLane({
    sink,
    sessionId: PARENT,
    agent: 'grok',
    agentName: 'Grok',
    generation: GENERATION,
    providerSessionId: REAL_PROVIDER_SESSION,
    dialect: GENERIC_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    now: () => ++clock,
    onInputAccepted: (clientMessageId) => turns.accept(clientMessageId),
    onFailed: (reason) => {
      throw new Error(`lane failed unexpectedly: ${reason}`)
    }
  })

  child.subscribe((event) => {
    lane.apply(lane.translator.sessionEvent(event, ++clock))
  })

  turns = new AcpStructuredTurns({
    connection: child,
    withdrawRequests: () => undefined,
    withdrawPromptRequests: () => undefined,
    lane,
    agentName: 'Grok',
    dialect: GENERIC_ACP_DIALECT,
    now: () => ++clock,
    settle: (settlement) => settlements.push(settlement),
    sessionLost: (error) => sessionLosses.push(error)
  })

  realHarnesses.push({ turns, lane, agent, child })

  const realSession: AcpStructuredSession = {
    ...makeSession({ providerSessionId: REAL_PROVIDER_SESSION }),
    lane,
    turns
  }
  return { agent, child, lane, turns, prompts, steps, settlements, sessionLosses, realSession }
}

describe('readAcpControlBinding with real AcpStructuredLane, AcpStructuredTurns and FakeAcpChild', () => {
  it('reports idle canFollowUp true, holds foreign steers, and restores canFollowUp after release', async () => {
    const h = await createRealBindingHarness()
    expect(readAcpControlBinding(h.realSession)?.canFollowUp).toBe(true)
    expect(h.turns.holdsSteers()).toBe(false)

    const release = h.turns.holdSteer()
    expect(h.turns.holdsSteers()).toBe(true)
    expect(h.turns.holdsSteers(1)).toBe(false)
    expect(readAcpControlBinding(h.realSession)?.canFollowUp).toBe(false)

    release()
    expect(h.turns.holdsSteers()).toBe(false)
    expect(readAcpControlBinding(h.realSession)?.canFollowUp).toBe(true)
    expect(h.prompts).toHaveLength(0)
    expect(h.sessionLosses).toEqual([])
  }, 20_000)

  it('refuses a live prompt turn, refuses once stopped, and restores canFollowUp after settlement', async () => {
    const h = await createRealBindingHarness()
    expect(readAcpControlBinding(h.realSession)?.canFollowUp).toBe(true)

    h.turns.dispatch(
      {
        clientMessageId: 'real-binding-turn-1',
        prompt: [{ type: 'text', text: 'start a real turn on the scripted child' }],
        requestedAt: 1_700_000_000_100
      },
      'mail'
    )

    await vi.waitFor(
      () => {
        if (h.prompts.length !== 1 || readAcpControlBinding(h.realSession)?.canFollowUp !== false) {
          throw new Error('real prompt turn not open on binding yet')
        }
      },
      { timeout: 10_000, interval: 20 }
    )
    expect(readAcpControlBinding(h.realSession)?.turnId).not.toBeNull()
    expect(h.turns.running).toBe(true)
    expect(h.turns.holdsSteers()).toBe(false)

    h.turns.stop(1_700_000_000_200)
    expect(h.turns.stopped).toBe(true)
    expect(readAcpControlBinding(h.realSession)?.canFollowUp).toBe(false)

    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    await vi.waitFor(
      async () => {
        await h.turns.whenIdle()
        if (readAcpControlBinding(h.realSession)?.canFollowUp !== true) {
          throw new Error('canFollowUp not restored after settlement')
        }
      },
      { timeout: 10_000, interval: 20 }
    )
    expect(readAcpControlBinding(h.realSession)?.canFollowUp).toBe(true)
    expect(h.turns.stopped).toBe(false)
    expect(h.sessionLosses).toEqual([])
  }, 20_000)
})
