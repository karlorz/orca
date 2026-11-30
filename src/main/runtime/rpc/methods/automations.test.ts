import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../dispatcher'
import type { RpcRequest } from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { AUTOMATION_METHODS } from './automations/automations'

function makeRequest(method: string, params?: unknown): RpcRequest {
  return { id: 'req-1', authToken: 'tok', method, params }
}

describe('automation RPC methods', () => {
  it('forwards an optional launch model and keeps an unset one undefined', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      createAutomation: vi.fn().mockResolvedValue({ id: 'auto-2' })
    } as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await dispatcher.dispatch(
      makeRequest('automation.create', {
        name: 'Grok sweep',
        prompt: 'Triage alerts',
        agentId: 'grok',
        model: 'deepseek-v4-flash',
        reasoningEffort: 'xhigh',
        repo: 'repo-1',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1
      })
    )
    await dispatcher.dispatch(
      makeRequest('automation.create', {
        name: 'Default model',
        prompt: 'Triage alerts',
        agentId: 'grok',
        repo: 'repo-1',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1
      })
    )

    const calls = (runtime.createAutomation as unknown as { mock: { calls: [unknown][] } }).mock
      .calls
    expect(calls).toHaveLength(2)
    expect((calls[0][0] as { model?: string; reasoningEffort?: string }).model).toBe(
      'deepseek-v4-flash'
    )
    expect((calls[0][0] as { reasoningEffort?: string }).reasoningEffort).toBe('xhigh')
    // Absent, not present-and-undefined: the store's spread would otherwise carry
    // a key it cannot tell from a caller that meant to clear the field.
    expect(Object.hasOwn(calls[1][0] as object, 'model')).toBe(false)
  })

  it('returns a cursor page when the caller requests a bounded run history', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      listAutomationRunsPage: vi.fn().mockReturnValue({
        runs: [{ id: 'run-100', automationId: 'auto-1' }],
        nextCursor: '100'
      })
    } as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await expect(
      dispatcher.dispatch(makeRequest('automation.runs', { automationId: 'auto-1', limit: 100 }))
    ).resolves.toMatchObject({
      ok: true,
      result: { nextCursor: '100' }
    })
    expect(runtime.listAutomationRunsPage).toHaveBeenCalledWith('auto-1', undefined, 100, undefined)
  })

  it('rejects unknown providers and invalid schedules', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      createAutomation: vi.fn()
    } as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.create', {
          name: 'Bad provider',
          prompt: 'Run',
          agentId: 'not-real',
          repo: 'repo-1',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: 1
        })
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.create', {
          name: 'Bad effort',
          prompt: 'Run',
          agentId: 'grok',
          reasoningEffort: 'bogus',
          repo: 'repo-1',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: 1
        })
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.create', {
          name: 'Bad schedule',
          prompt: 'Run',
          agentId: 'codex',
          repo: 'repo-1',
          rrule: 'not a schedule',
          dtstart: 1
        })
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
  })

  it('preserves null baseBranch update values through the RPC boundary', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      updateAutomation: vi.fn().mockResolvedValue({ id: 'auto-1', baseBranch: null })
    } as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await dispatcher.dispatch(
      makeRequest('automation.update', {
        id: 'auto-1',
        updates: { baseBranch: null }
      })
    )

    expect(runtime.updateAutomation).toHaveBeenCalledWith(
      'auto-1',
      { baseBranch: null },
      { expectedOwner: undefined, destination: undefined }
    )
  })
})
