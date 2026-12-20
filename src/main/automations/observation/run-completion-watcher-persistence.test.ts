import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import {
  AutomationRunCompletionWatcher,
  type AutomationRunCompletionObservation
} from './run-completion-watcher'

function dispatchedRun(): AutomationRun {
  return {
    id: 'run',
    automationId: 'automation',
    title: 'Review',
    scheduledFor: 10,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'workspace',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab',
    terminalPaneKey: 'tab:leaf',
    terminalPtyId: 'pty',
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 10,
    dispatchedAt: 10,
    createdAt: 10
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => {
    resolve = accept
  })
  return { promise, resolve }
}

const watchers: AutomationRunCompletionWatcher[] = []
afterEach(() => {
  watchers.splice(0).forEach((watcher) => watcher.dispose())
  vi.restoreAllMocks()
})

function fixture() {
  let run = dispatchedRun()
  const completion = deferred<AutomationRunCompletionObservation>()
  const observeCompletion = vi.fn(() => completion.promise)
  const persist = vi.fn(async (result: AutomationDispatchResult) => {
    run = { ...run, status: result.status, error: result.error ?? null }
  })
  const watcher = new AutomationRunCompletionWatcher({
    observer: { resolveRunTerminal: () => 'handle', observeCompletion },
    readRun: () => run,
    markDispatchResult: persist
  })
  watchers.push(watcher)
  return {
    watcher,
    completion,
    observeCompletion,
    persist,
    read: () => run,
    replace: (next: AutomationRun) => {
      run = next
    }
  }
}

describe('host automation completion persistence', () => {
  it('shares one observation across repeated watch and retained-run reconciliation', async () => {
    const h = fixture()
    h.watcher.watch(h.read())
    h.watcher.watch(h.read())
    h.watcher.reconcileRetainedRuns([h.read()])
    h.completion.resolve({ status: 'completed' })
    await vi.waitFor(() => expect(h.persist).toHaveBeenCalledOnce())
    expect(h.observeCompletion).toHaveBeenCalledOnce()
  })

  it.each(['completed', 'dispatch_failed'] as const)(
    'does not reopen an already %s run',
    async (status) => {
      const h = fixture()
      h.watcher.watch(h.read())
      h.replace({ ...h.read(), status })
      h.completion.resolve({ status: status === 'completed' ? 'dispatch_failed' : 'completed' })
      await new Promise((resolve) => setImmediate(resolve))
      expect(h.persist).not.toHaveBeenCalled()
      expect(h.read().status).toBe(status)
    }
  )

  it.each(['completed', 'dispatch_failed'] as const)(
    'keeps one owner while a %s write is pending',
    async (status) => {
      const h = fixture()
      const write = deferred<void>()
      h.persist.mockImplementationOnce(() => write.promise)
      h.watcher.watch(h.read())
      h.completion.resolve({
        status,
        error: status === 'dispatch_failed' ? 'Provider refused' : null
      })
      await vi.waitFor(() => expect(h.persist).toHaveBeenCalledOnce())
      h.watcher.watch(h.read())
      h.watcher.reconcileRetainedRuns([h.read()])
      expect(h.observeCompletion).toHaveBeenCalledOnce()
      expect(h.persist).toHaveBeenCalledWith(
        expect.objectContaining({ status }),
        expect.any(Function)
      )
      write.resolve()
    }
  )

  it('can retry a rejected result through retained-run reconciliation', async () => {
    const h = fixture()
    const failure = new Error('disk unavailable')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.persist.mockRejectedValueOnce(failure)
    h.watcher.watch(h.read())
    h.completion.resolve({ status: 'dispatch_failed', error: 'Provider refused' })
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith(
        '[automations] failed to persist watched run completion:',
        failure
      )
    )
    expect(h.read().status).toBe('dispatched')
    h.watcher.reconcileRetainedRuns([h.read()])
    await vi.waitFor(() => expect(h.read().status).toBe('dispatch_failed'))
    expect(h.persist).toHaveBeenCalledTimes(2)
    expect(h.read().error).toBe('Provider refused')
  })

  it('retains diagnostic output and exact terminal identity in the failure write', async () => {
    const h = fixture()
    h.watcher.watch(h.read())
    const outputSnapshot = {
      format: 'plain_text' as const,
      content: 'Final provider refusal',
      capturedAt: 20,
      truncated: false
    }
    h.completion.resolve({ status: 'dispatch_failed', error: 'Provider refused', outputSnapshot })
    await vi.waitFor(() => expect(h.persist).toHaveBeenCalledOnce())
    expect(h.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'dispatch_failed',
        terminalPaneKey: 'tab:leaf',
        terminalPtyId: 'pty',
        outputSnapshot
      }),
      expect.any(Function)
    )
  })
})
