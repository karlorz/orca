import { afterEach, describe, expect, it } from 'vitest'
import { AgentSessionRefusalError, refuse } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { StructuredAgentSessionInputNotAdmitted } from '../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { liveInputNotDelivered } from '../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  closeAcpAdapterRigs,
  openAcpAdapterRig,
  SESSION,
  PROVIDER_SESSION
} from './acp-structured-adapter.test-support'
import type { AcpAdapterRig } from './acp-structured-adapter.test-support'

afterEach(async () => {
  await closeAcpAdapterRigs()
})

import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'

const BODY: AgentJournalMessageItem = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello bound adapter' }] }

describe('ACP adapter bound-control side-effect boundaries over synthetic transport', () => {
  it('keeps providerSessionId separate from parent session id and runs beforePromptWrite once before prompt write', async () => {
    const rig: AcpAdapterRig = await openAcpAdapterRig()
    await rig.acquire()
    const binding = rig.adapter.controlBinding(SESSION)
    expect(binding?.nativeSessionId).toBe(PROVIDER_SESSION)
    expect(binding?.nativeSessionId).not.toBe(SESSION)

    const beforePrompts = rig.sent('session/prompt').length
    const order: string[] = []
    const outcome = await rig.adapter.dispatch({
      sessionId: SESSION,
      clientMessageId: 'bound-adapter-send-1',
      body: BODY,
      fence: 1,
      beforeDispatch: async () => {
        order.push('beforeDispatch:start')
        await Promise.resolve()
        order.push('beforeDispatch:end')
      },
      beforePromptWrite: () => {
        order.push('beforePromptWrite')
      }
    })
    await rig.settle()
    expect(order).toEqual(['beforeDispatch:start', 'beforeDispatch:end', 'beforePromptWrite'])
    expect(outcome).toMatchObject({ state: 'admitted' })
    expect(rig.sent('session/prompt')).toHaveLength(beforePrompts + 1)
  })

  it('refuses stale binding synchronously after the final await with typed unwritten refusal and zero prompt writes', async () => {
    const rig: AcpAdapterRig = await openAcpAdapterRig()
    await rig.acquire()
    const beforePrompts = rig.sent('session/prompt').length
    let stale = false
    let hookCalls = 0
    const order: string[] = []

    let caught: unknown
    try {
      await rig.adapter.dispatch({
        sessionId: SESSION,
        clientMessageId: 'bound-adapter-stale-1',
        body: BODY,
        fence: 1,
        beforeDispatch: async () => {
          order.push('beforeDispatch:start')
          await new Promise<void>((resolve) => setTimeout(resolve, 5))
          order.push('beforeDispatch:end')
          stale = true
        },
        beforePromptWrite: () => {
          hookCalls += 1
          order.push('beforePromptWrite')
          if (stale) {
            throw new StructuredAgentSessionInputNotAdmitted(liveInputNotDelivered())
          }
        }
      })
    } catch (error) {
      caught = error
    }
    await rig.settle()

    expect(order).toEqual(['beforeDispatch:start', 'beforeDispatch:end', 'beforePromptWrite'])
    expect(hookCalls).toBe(1)
    expect(caught).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect((caught as StructuredAgentSessionInputNotAdmitted).outcome).toMatchObject({
      state: 'rejected'
    })
    expect(rig.sent('session/prompt')).toHaveLength(beforePrompts)
  })

  it('runs beforeCancel after resolveLiveTurnId and before closeAcpChildSessions and interruptAcpTurn effects', async () => {
    const rig: AcpAdapterRig = await openAcpAdapterRig()
    await rig.acquire()
    const sent = await rig.adapter.dispatch({
      sessionId: SESSION,
      clientMessageId: 'bound-adapter-turn-1',
      body: BODY,
      fence: 1
    })
    expect(sent).toMatchObject({ state: 'admitted' })
    await rig.frame('session/prompt')
    const activeTurnId = rig.adapter.controlBinding(SESSION)?.turnId
    expect(activeTurnId).not.toBeNull()

    const order: string[] = []
    const refusal = refuse(
      'agent_session_ownership_unknown',
      { reason: 'leaseMoved' },
      'Binding changed before cancel.'
    )
    let caught: unknown
    try {
      await rig.adapter.cancelTurn({
        sessionId: SESSION,
        turnId: activeTurnId ?? undefined,
        fence: 1,
        resolveLiveTurnId: async () => {
          order.push('resolveLiveTurnId')
          await Promise.resolve()
          return activeTurnId ?? null
        },
        beforeCancel: () => {
          order.push('beforeCancel')
          throw new AgentSessionRefusalError(refusal)
        }
      })
    } catch (error) {
      caught = error
    }
    expect(order).toEqual(['resolveLiveTurnId', 'beforeCancel'])
    expect(caught).toBeInstanceOf(AgentSessionRefusalError)
    // No close or interrupt side effect ran: binding is still live on the same open turn.
    const afterBinding = rig.adapter.controlBinding(SESSION)
    expect(afterBinding?.turnId).toBe(activeTurnId)

    const allowed = await rig.adapter.cancelTurn({
      sessionId: SESSION,
      turnId: activeTurnId ?? undefined,
      fence: 1,
      resolveLiveTurnId: async () => activeTurnId ?? null
    })
    expect(allowed.cancelled).toBe(true)
  })
})
