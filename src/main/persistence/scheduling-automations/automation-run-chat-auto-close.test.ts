import { expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import { updateAutomationRunChatAutoClose } from './automation-run-chat-auto-close'
import { updateAutomationRun, type AutomationRunOperations } from './automation-run-operations'

function chatRun(): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: 'chat-1',
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: 1_000,
    createdAt: 1_000
  }
}

it('changes only chat lifecycle state across run completion and Keep open', () => {
  const operations: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these operations read and write only these two state fields.
    state: { automations: [], automationRuns: [chatRun()] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  updateAutomationRunChatAutoClose(operations, chatRun(), 'chat-1', {
    sessionId: 'chat-1',
    closesAt: null,
    kept: false
  })
  const completed = updateAutomationRun(operations, {
    runId: 'run-1',
    status: 'completed',
    outputSnapshot: {
      format: 'plain_text',
      content: 'done',
      capturedAt: 2_000,
      truncated: false
    },
    error: null
  })
  expect(completed.chatAutoClose).toEqual({
    sessionId: 'chat-1',
    closesAt: null,
    kept: false
  })
  expect(pruneAutomationRuns([completed], 0).map((run) => run.id)).toEqual(['run-1'])
  operations.state.automationRuns.push({ ...chatRun(), id: 'run-2' })
  expect(
    updateAutomationRunChatAutoClose(operations, { ...chatRun(), id: 'run-2' }, 'chat-1', {
      sessionId: 'chat-1',
      closesAt: null,
      kept: false
    })
  ).toBeNull()

  expect(
    updateAutomationRunChatAutoClose(
      operations,
      { ...chatRun(), automationId: 'another-automation' },
      'chat-1',
      null
    )
  ).toBeNull()

  const kept = updateAutomationRunChatAutoClose(operations, chatRun(), 'chat-1', {
    sessionId: 'chat-1',
    closesAt: null,
    kept: true
  })
  expect(
    updateAutomationRunChatAutoClose(operations, chatRun(), 'someone-elses-chat', null)
  ).toBeNull()
  expect(kept).toMatchObject({
    status: 'completed',
    outputSnapshot: { content: 'done' },
    chatAutoClose: { kept: true }
  })
  if (!kept) {
    throw new Error('Keep open update was refused')
  }
  expect(pruneAutomationRuns([kept], 0)).toEqual([])
  const { chatAutoClose: _dropped, ...withoutLifecycle } = kept
  expect(updateAutomationRunChatAutoClose(operations, chatRun(), 'chat-1', null)).toEqual(
    withoutLifecycle
  )
})
