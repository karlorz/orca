import { expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import {
  persistAutomationRunTerminalHistory,
  updateAutomationRunChatAutoClose,
  updateAutomationRunTerminalAutoClose
} from './automation-run-chat-auto-close'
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
    workspaceId: 'ws-1',
    closesAt: null,
    kept: false,
    graceStartedAt: null,
    activityGeneration: 0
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
    workspaceId: 'ws-1',
    closesAt: null,
    kept: false,
    graceStartedAt: null,
    activityGeneration: 0
  })
  expect(pruneAutomationRuns([completed], 0).map((run) => run.id)).toEqual(['run-1'])
  operations.state.automationRuns.push({ ...chatRun(), id: 'run-2' })
  expect(
    updateAutomationRunChatAutoClose(operations, { ...chatRun(), id: 'run-2' }, 'chat-1', {
      sessionId: 'chat-1',
      workspaceId: 'ws-1',
      closesAt: null,
      kept: false,
      graceStartedAt: null,
      activityGeneration: 0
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
    workspaceId: 'ws-1',
    closesAt: null,
    kept: true,
    graceStartedAt: null,
    activityGeneration: 0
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
  expect(pruneAutomationRuns([kept], 0).map((run) => run.id)).toEqual(['run-1'])
  const { chatAutoClose: _dropped, ...withoutLifecycle } = kept
  expect(updateAutomationRunChatAutoClose(operations, chatRun(), 'chat-1', null)).toEqual(
    withoutLifecycle
  )
})

function terminalRun(): AutomationRun {
  return {
    id: 'run-term',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'completed',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: 'tab:leaf',
    terminalPtyId: 'pty-1',
    outputSnapshot: {
      format: 'plain_text',
      content: 'done',
      capturedAt: 9,
      truncated: false
    },
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: 1_000,
    createdAt: 1_000,
    terminalAutoClose: {
      paneKey: 'tab:leaf',
      ptyId: 'pty-1',
      incarnationId: 'inc-1',
      workspaceId: 'ws-1',
      closesAt: 1,
      kept: false,
      activityGeneration: 0
    }
  }
}

it('persists a marker-only terminal lifecycle change through the tracked flush', () => {
  const flush: Parameters<AutomationRunOperations['flush']>[0][] = []
  const operations: AutomationRunOperations = {
    state: { automations: [], automationRuns: [terminalRun()] } as unknown as PersistedState,
    flush: (options) => flush.push(options),
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const before = operations.state.automationRuns[0]
  const marked = updateAutomationRunTerminalAutoClose(operations, before, {
    ...before.terminalAutoClose!,
    firstEnableGraceVersion: 1
  })
  expect(marked).not.toBe(before)
  expect(marked?.terminalAutoClose).toMatchObject({
    firstEnableGraceVersion: 1,
    closesAt: 1
  })
  expect(flush).toEqual([{ touchedAutomations: false }])
  const roundTripped = JSON.parse(JSON.stringify(marked)) as AutomationRun
  expect(roundTripped.terminalAutoClose?.firstEnableGraceVersion).toBe(1)
})

it('writes detached history outside terminalAutoClose and prune still keeps the run', () => {
  const operations: AutomationRunOperations = {
    state: { automations: [], automationRuns: [terminalRun()] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const history = {
    worktreeId: 'ws-1',
    paneKey: 'tab:leaf',
    agent: 'claude',
    providerSession: {
      key: 'session_id' as const,
      id: 'sess-1',
      transcriptPath: '/tmp/journal.jsonl'
    },
    outputCapturedAt: 9,
    operationId: 'op-1',
    state: 'archived' as const
  }
  const saved = persistAutomationRunTerminalHistory(operations, terminalRun(), history)
  expect(saved?.terminalHistory).toEqual(history)
  expect(saved?.terminalAutoClose?.paneKey).toBe('tab:leaf')
  expect(pruneAutomationRuns([saved!], 0).map((run) => run.id)).toEqual(['run-term'])
  const dropped = updateAutomationRunTerminalAutoClose(operations, saved!, null)
  expect(dropped?.terminalAutoClose).toBeUndefined()
  expect(dropped?.terminalHistory).toEqual(history)
  expect(pruneAutomationRuns([dropped!], 0).map((run) => run.id)).toEqual(['run-term'])
  const retired = persistAutomationRunTerminalHistory(operations, dropped!, {
    ...history,
    state: 'retired'
  })
  expect(retired?.terminalHistory?.state).toBe('retired')
  expect(persistAutomationRunTerminalHistory(operations, chatRun(), history)).toBeNull()
})
