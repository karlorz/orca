import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { normalizeLoadedAutomationRuns } from '../persistence/loading-store/profile-loading/normalize-loaded-state-collections'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { makeTestBot } from './bot.test-fixture'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

const NOTICE =
  "This run's message was answered together with another message, so its result wasn't posted."

describe('a run answered together with another message', () => {
  it('completes: its prompt was handled in the turn that answered it', async () => {
    const completion = await deliverBotRunResult(
      {
        notify: () => {
          throw new Error('unexpected notice')
        },
        noteToChat: async () => {
          throw new Error('unexpected note')
        },
        homeOf: () => {
          throw new Error('unexpected home')
        },
        sendToChat: async () => {
          throw new Error('unexpected message')
        },
        postAsBot: () => {
          throw new Error('unexpected post')
        },
        cloudSignedOut: () => false,
        noteToRun: async () => {
          throw new Error('unexpected note')
        },
        replyInThread: () => {
          throw new Error('unexpected reply')
        },
        turnForOf: async () => {
          throw new Error('unexpected turn lookup')
        }
      } satisfies BotRunDeliveryDependencies,
      {
        automation: { id: 'a1', name: 'test', dtstart: 1, bot: undefined },
        run: { id: 'r1', trigger: 'manual' },
        bot: makeTestBot(),
        target: { runsIn: 'new', resultsTo: 'none' },
        sessionId: 'session-1',
        ended: { unavailable: 'shared' }
      } satisfies BotRunResult
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null, error: NOTICE })
  })

  it('reads as completed when an older build stored it as failed', () => {
    const run: AutomationRun = {
      id: 'r1',
      automationId: 'a1',
      runNumber: 25,
      status: 'dispatch_failed',
      error: NOTICE,
      createdAt: 1,
      scheduledFor: 1,
      title: 'test',
      trigger: 'manual',
      workspaceId: null,
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: null,
      precheckResult: null,
      usage: null,
      startedAt: null,
      dispatchedAt: null
    }
    const other = { ...run, id: 'r2', runNumber: 26, error: 'Could not start.' }
    let saved = false
    const runs = normalizeLoadedAutomationRuns(
      { ...getDefaultPersistedState('/tmp/test'), automationRuns: [run, other] },
      () => (saved = true)
    )
    expect(runs.map((r) => r.status)).toEqual(['completed', 'dispatch_failed'])
    expect(saved).toBe(true)
  })
})
