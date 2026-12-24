import { expect, it } from 'vitest'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { stopCodexGoal } from './codex-structured-goal-stop'
import {
  createCodexTurnOpenWaits,
  interruptOpeningCodexTurn
} from './codex-structured-turn-open-wait'

it('refuses Codex Stop before reading or pausing the goal', async () => {
  const methods: string[] = []
  const session = {
    threadId: 'thread',
    ended: false,
    connection: {
      closed: false,
      request: async (method: string) => {
        methods.push(method)
        return { goal: { status: 'active' } }
      }
    }
  } as unknown as CodexSession
  await expect(
    stopCodexGoal({
      session,
      stoppedAt: Date.now(),
      current: () => true,
      interrupt: async () => {
        methods.push('interrupt')
        return { cancelled: true }
      },
      beforeCancel: () => {
        throw agentSessionRefusalError('agent_session_operation_unknown', { reason: 'outcomeUnknown' })
      }
    })
  ).rejects.toMatchObject({ refusal: { code: 'agent_session_operation_unknown' } })
  expect(methods).toEqual([])
})

it('refuses the first opening interrupt before the provider call', async () => {
  const interrupts: number[] = []
  await expect(
    interruptOpeningCodexTurn(
      {
        threadId: 'thread',
        turnOpenWaits: createCodexTurnOpenWaits(),
        dispatchEchoes: {
          answeredUnopenedTurn: () => 'turn-1',
          leftUnopened: () => undefined,
          answeredTurnLeftUnopened: () => undefined
        }
      },
      'turn-1',
      async () => {
        interrupts.push(1)
        return { cancelled: true }
      },
      () => true,
      Date.now() + 1_000,
      () => {
        throw agentSessionRefusalError('agent_session_operation_unknown', { reason: 'outcomeUnknown' })
      }
    )
  ).rejects.toMatchObject({ refusal: { code: 'agent_session_operation_unknown' } })
  expect(interrupts).toEqual([])
})

it('refuses the second opening interrupt after wait without calling interrupt again', async () => {
  const interrupts: number[] = []
  const waits = createCodexTurnOpenWaits()
  const session = {
    threadId: 'thread',
    activeTurnIds: new Set<string>(),
    turnOpenWaits: {
      wait: async () => {
        waits.releaseAll()
      }
    },
    dispatchEchoes: {
      answeredUnopenedTurn: () => 'turn-1',
      leftUnopened: () => undefined,
      answeredTurnLeftUnopened: () => undefined
    }
  }
  await expect(
    interruptOpeningCodexTurn(
      session,
      'turn-1',
      async () => {
        interrupts.push(interrupts.length + 1)
        session.activeTurnIds.add('turn-1')
        return {
          cancelled: false,
          refusal: { detail: { text: 'no active turn to interrupt' } }
        }
      },
      () => true,
      Date.now() + 1_000,
      () => {
        if (interrupts.length === 1) {
          throw agentSessionRefusalError('agent_session_operation_unknown', {
            reason: 'outcomeUnknown'
          })
        }
      }
    )
  ).rejects.toMatchObject({ refusal: { code: 'agent_session_operation_unknown' } })
  expect(interrupts).toEqual([1])
})
