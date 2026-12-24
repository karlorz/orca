import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { ClaudeControlRequestError } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import { cancelClaudeTurn } from '../turns/claude-structured-control-actions'
import { ClaudeJournalPrompts } from './claude-structured-journal-prompts'

/** One open Claude approval card and the cancellation cause its row ends with. */
function openCard() {
  const written: AgentJournalItemBody[] = []
  const prompts = new ClaudeJournalPrompts({
    sink: {
      appendItem: (_identity, body) => written.push(body),
      appendTombstone: () => {},
      publish: () => {}
    },
    turnScope: () => ({ kind: 'thread' })
  })
  prompts.handle({
    type: 'prompt',
    sessionId: 's',
    prompt: {
      requestId: 'r',
      promptKey: 'r',
      toolUseId: 'tool',
      toolName: 'Bash',
      kind: 'approval',
      input: { command: 'ls' },
      suggestions: [],
      questionIds: [],
      settle: () => {}
    }
  })
  const cause = () => {
    const body = written.at(-1)
    return body?.kind === 'approval' && body.resolution.state === 'cancelled'
      ? body.resolution.cancelCause
      : null
  }
  return { prompts, cause }
}

/** Stops the card's turn; Claude drops the card while the interrupt runs, as it does for a Stop. */
async function stopTurn(prompts: ClaudeJournalPrompts, refused = false): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the ClaudeSession fields cancelClaudeTurn reads.
  const session = {
    capabilities: [],
    dispatchWaiters: [],
    retiredDispatchWaiters: [],
    translator: { journalPrompts: prompts },
    connection: {
      interrupt: async () => {
        if (refused) {
          throw new ClaudeControlRequestError('interrupt', 'not running')
        }
        prompts.cancel('r')
        return { still_queued: [] }
      }
    }
  } as unknown as ClaudeSession
  await cancelClaudeTurn(session, 2_000)
}

it("records an aborted SDK request as aborted: Orca can't tell a withdrawal from a Stop or exit", () => {
  const card = openCard()
  card.prompts.cancel('r')
  expect(card.cause()).toBe('aborted')
})

it('records that the agent ended for a request the SDK dropped as its output ended', () => {
  const card = openCard()
  card.prompts.cancel('r', true)
  expect(card.cause()).toBe('agentEnded')
})

it("records that the turn ended for a card Claude dropped on Orca's Stop", async () => {
  const card = openCard()
  await stopTurn(card.prompts)
  expect(card.cause()).toBe('turnEnded')
})

it('keeps a card aborted when Claude refused the Stop and dropped the card later', async () => {
  const card = openCard()
  await stopTurn(card.prompts, true)
  card.prompts.cancel('r')
  expect(card.cause()).toBe('aborted')
})

it('refuses Stop before interrupt and leaves the open approval card', async () => {
  const card = openCard()
  let interrupted = false
  const session = {
    capabilities: [],
    dispatchWaiters: [],
    retiredDispatchWaiters: [],
    translator: { journalPrompts: card.prompts },
    connection: {
      interrupt: async () => {
        interrupted = true
        card.prompts.cancel('r')
        return { still_queued: [] }
      }
    }
  } as unknown as ClaudeSession
  await expect(
    cancelClaudeTurn(session, 2_000, () => true, undefined, undefined, () => {
      throw agentSessionRefusalError('agent_session_operation_unknown', { reason: 'outcomeUnknown' })
    })
  ).rejects.toMatchObject({ refusal: { code: 'agent_session_operation_unknown' } })
  expect(interrupted).toBe(false)
  expect(card.cause()).toBe(null)
})

it('refuses queued withdrawal after interrupt currentness without cancelAsyncMessage', async () => {
  const card = openCard()
  let interrupted = false
  let withdrew = false
  let guards = 0
  const session = {
    capabilities: [],
    dispatchWaiters: [],
    retiredDispatchWaiters: [],
    translator: { journalPrompts: card.prompts },
    connection: {
      interrupt: async () => {
        interrupted = true
        return { still_queued: ['queued-1'] }
      },
      cancelAsyncMessage: async () => {
        withdrew = true
        return true
      }
    }
  } as unknown as ClaudeSession
  await expect(
    cancelClaudeTurn(session, 2_000, () => true, undefined, undefined, () => {
      guards += 1
      if (guards === 2) {
        throw agentSessionRefusalError('agent_session_operation_unknown', { reason: 'outcomeUnknown' })
      }
    })
  ).rejects.toMatchObject({ refusal: { code: 'agent_session_operation_unknown' } })
  expect(interrupted).toBe(true)
  expect(withdrew).toBe(false)
})
