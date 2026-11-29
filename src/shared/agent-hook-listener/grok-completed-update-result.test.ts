import { prefetchGrokHookResult } from './grok-result-discovery'
import { createHookListenerState } from './listener-state'
import { cacheGrokCompletedResult, completedGrokResultKey } from './grok-completed-result-cache'
import {
  boundedAutomationAssistantResult,
  readGrokAutomationAssistantResult
} from '../automation-assistant-result'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readGrokCompletedUpdateResult } from './grok-completed-update-result'
import { extractGrokToolFields } from './providers/grok/grok-tool-fields'

let home: string
let sessionDir: string
const sessionId = 'session-1'
const promptId = 'prompt-1'
const hook = { sessionId, promptId, cwd: '/workspace' }
function update(kind: string, fields: Record<string, unknown> = {}, session = sessionId) {
  return {
    method:
      kind === 'turn_completed' || kind === 'hook_execution'
        ? '_x.ai/session/update'
        : 'session/update',
    params: { sessionId: session, update: { sessionUpdate: kind, ...fields } }
  }
}
function assistant(text: string) {
  return update('agent_message_chunk', { content: { type: 'text', text } })
}
function completed(prompt = promptId) {
  return update('turn_completed', { prompt_id: prompt, stop_reason: 'refusal' })
}
function writeUpdates(rows: unknown[]) {
  writeFileSync(
    join(sessionDir, 'updates.jsonl'),
    `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`
  )
  return readGrokCompletedUpdateResult(hook, home)
}

describe('Grok completed update result', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-grok-completed-update-'))
    sessionDir = join(home, 'sessions', encodeURIComponent(hook.cwd), sessionId)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(
      join(sessionDir, 'chat_history.jsonl'),
      `${JSON.stringify({ type: 'assistant', content: [] })}\n`
    )
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('recovers final assistant text from the completed provider turn', async () => {
    await writeUpdates([
      update('tool_call_update', { status: 'completed' }),
      assistant('Provider refused '),
      assistant('this request.'),
      completed(),
      update('hook_execution', { event_name: 'stop_failure', prompt_id: promptId })
    ])
    expect(await readGrokCompletedUpdateResult(hook, home)).toBe('Provider refused this request.')
    expect(extractGrokToolFields('StopFailure', hook, home)).toEqual({
      lastAssistantMessage: 'Provider refused this request.'
    })
  })

  it('recovers the full automation report only for the exact completed prompt', async () => {
    const content = 'R'.repeat(9379)
    await writeUpdates([assistant(content), completed()])
    expect(readGrokAutomationAssistantResult(hook, { grokHome: home })).toEqual({
      content,
      providerSessionId: sessionId,
      providerPromptId: promptId,
      truncated: false
    })
    expect(
      readGrokAutomationAssistantResult({ ...hook, promptId: 'other' }, { grokHome: home })
    ).toBeUndefined()
    expect(
      boundedAutomationAssistantResult({
        content: 'X'.repeat(300000),
        truncated: false,
        providerSessionId: sessionId,
        providerPromptId: promptId
      })
    ).toEqual({
      content: 'X'.repeat(256 * 1024),
      truncated: true,
      providerSessionId: sessionId,
      providerPromptId: promptId
    })
  })

  it('prefetches a shutdown without prompt only from the matching active session', async () => {
    await writeUpdates([assistant('Shutdown report'), completed()])
    const key = completedGrokResultKey(hook, home)
    if (!key) {
      throw new Error('Expected fixture identity')
    }
    cacheGrokCompletedResult(key, undefined)
    const state = createHookListenerState()
    state.grokActiveTurnByPaneKey.set('pane-1', { sessionId, promptId })
    const record = { sessionId, cwd: hook.cwd, hookEventName: 'SessionEnd' }
    await prefetchGrokHookResult(
      'grok',
      { paneKey: 'pane-1', grokHome: home, payload: record },
      undefined,
      state
    )
    expect(
      readGrokAutomationAssistantResult(record, { grokHome: home }, { sessionId, promptId })
    ).toMatchObject({ content: 'Shutdown report' })
    cacheGrokCompletedResult(key, undefined)
    state.grokActiveTurnByPaneKey.set('pane-1', { sessionId: 'another-session', promptId })
    await prefetchGrokHookResult(
      'grok',
      { paneKey: 'pane-1', grokHome: home, payload: record },
      undefined,
      state
    )
    expect(
      readGrokAutomationAssistantResult(record, { grokHome: home }, { sessionId, promptId })
    ).toBeUndefined()
  })

  it('does not replace direct hook final text', async () => {
    await writeUpdates([assistant('streamed'), completed()])
    expect(
      extractGrokToolFields('StopFailure', { ...hook, lastAssistantMessage: 'direct' }, home)
    ).toEqual({ lastAssistantMessage: 'direct' })
  })

  it('borrows a missing shutdown prompt only from the same provider session', async () => {
    await writeUpdates([assistant('Final report'), completed()])
    const shutdown = { sessionId, cwd: hook.cwd }
    expect(
      readGrokAutomationAssistantResult(shutdown, { grokHome: home }, { sessionId, promptId })
    ).toMatchObject({ content: 'Final report', providerPromptId: promptId })
    expect(
      readGrokAutomationAssistantResult(
        shutdown,
        { grokHome: home },
        { sessionId: 'other-session', promptId }
      )
    ).toBeUndefined()
    expect(
      readGrokAutomationAssistantResult(
        { ...shutdown, promptId: 'other-prompt' },
        { grokHome: home },
        { sessionId, promptId }
      )
    ).toBeUndefined()
    expect(
      readGrokAutomationAssistantResult(
        { ...shutdown, promptId: null },
        { grokHome: home },
        { sessionId, promptId }
      )
    ).toBeUndefined()
    await writeUpdates([assistant('Older report'), completed('older-prompt')])
    expect(
      readGrokAutomationAssistantResult(
        { ...shutdown, lastAssistantMessage: 'Older direct report' },
        { grokHome: home },
        { sessionId, promptId }
      )
    ).toBeUndefined()
  })

  it.each(['_x.ai/session_notification', 'x.ai/session_notification', 'x.ai/session/update'])(
    'accepts existing Grok completion dialect %s',
    async (method) => {
      await writeUpdates([
        assistant('Final reply'),
        update('response_completed'),
        update('hook_run_started'),
        update('available_commands_update'),
        { ...completed(), method }
      ])
      expect(await readGrokCompletedUpdateResult(hook, home)).toBe('Final reply')
    }
  )

  it('uses an exact-turn provider result when completion carries it', async () => {
    await writeUpdates([
      update('turn_completed', {
        prompt_id: promptId,
        stop_reason: 'refusal',
        agent_result: 'Final result'
      })
    ])
    expect(await readGrokCompletedUpdateResult(hook, home)).toBe('Final result')
  })

  it('uses exact-turn updates before a previous chat-history assistant response', async () => {
    writeFileSync(
      join(sessionDir, 'chat_history.jsonl'),
      `${JSON.stringify({ type: 'assistant', content: 'Previous reply' })}\n`
    )
    await writeUpdates([assistant('Final refusal'), completed()])
    expect(extractGrokToolFields('StopFailure', hook, home)).toEqual({
      lastAssistantMessage: 'Final refusal'
    })
  })

  it.each(
    [
      [assistant('older'), completed('other-prompt')],
      [assistant('unfinished')],
      [assistant('older'), completed(), update('user_message_chunk')],
      [assistant('older'), completed(), update('agent_thought_chunk')],
      [assistant('older'), completed(), update('tool_call')],
      [
        update(
          'agent_message_chunk',
          { content: { type: 'text', text: 'other session' } },
          'other-session'
        ),
        completed()
      ],
      [assistant('older'), completed(), update('tool_call_update', { content: 'tool result' })]
    ].map((rows) => ({ rows }))
  )('rejects unjoined or newer unfinished evidence %#', async ({ rows }) => {
    await writeUpdates(rows)
    expect(await readGrokCompletedUpdateResult(hook, home)).toBeUndefined()
  })

  it('requires a safe session and a prompt identity', async () => {
    await writeUpdates([assistant('final'), completed()])
    expect(await readGrokCompletedUpdateResult({ sessionId, cwd: hook.cwd }, home)).toBeUndefined()
    expect(
      await readGrokCompletedUpdateResult({ ...hook, sessionId: '../session-1' }, home)
    ).toBeUndefined()
  })

  it('does not search older completion behind malformed tail data', async () => {
    await writeUpdates([assistant('older'), completed()])
    writeFileSync(join(sessionDir, 'updates.jsonl'), '{invalid}\n', { flag: 'a' })
    expect(await readGrokCompletedUpdateResult(hook, home)).toBeUndefined()
  })

  it('discards an incomplete result at the scan budget', async () => {
    await writeUpdates([assistant('x'.repeat(300 * 1024)), completed()])
    expect(await readGrokCompletedUpdateResult(hook, home)).toBeUndefined()
  })

  it('joins assistant chunks across reverse-scan blocks', async () => {
    const text = 'x'.repeat(40 * 1024)
    await writeUpdates([
      update('agent_thought_chunk'),
      assistant(text),
      assistant(text),
      completed()
    ])
    expect(await readGrokCompletedUpdateResult(hook, home)).toBe(text + text)
  })
})
