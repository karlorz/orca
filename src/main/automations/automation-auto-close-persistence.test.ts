import { expect, it } from 'vitest'
import type { AutomationRunTerminalAutoClose } from '../../shared/automations/history/automation-run'
import { AutomationAutoClosePersistence } from './automation-auto-close-persistence'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('keeps a newer terminal lifecycle pending when an older save finishes', async () => {
  let lifecycle: AutomationRunTerminalAutoClose = {
    paneKey: 'tab:pane',
    workspaceId: 'ws-1',
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    closesAt: 120_000,
    kept: false,
    activityGeneration: 0,
    firstEnableGraceVersion: 1
  }
  const failed = new Set<string>()
  const firstEntered = deferred()
  const releaseFirst = deferred()
  const secondEntered = deferred()
  const releaseSecond = deferred()
  let calls = 0
  const persistence = new AutomationAutoClosePersistence(
    async () => {
      calls += 1
      if (calls === 1) {
        firstEntered.resolve()
        await releaseFirst.promise
      } else {
        secondEntered.resolve()
        await releaseSecond.promise
      }
    },
    failed,
    () => lifecycle
  )
  const first = persistence.terminal('tab:pane')
  await firstEntered.promise
  lifecycle = { ...lifecycle, kept: true, closesAt: null }
  const second = persistence.terminal('tab:pane')
  expect(failed.has('terminal:tab:pane')).toBe(true)
  releaseFirst.resolve()
  await expect(first).resolves.toBe(true)
  await secondEntered.promise
  expect(failed.has('terminal:tab:pane')).toBe(true)
  releaseSecond.resolve()
  await expect(second).resolves.toBe(true)
  expect(failed.has('terminal:tab:pane')).toBe(false)
})

it('retains an unacknowledged terminal lifecycle until its retry succeeds', async () => {
  const lifecycle: AutomationRunTerminalAutoClose = {
    paneKey: 'tab:pane',
    workspaceId: 'ws-1',
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    closesAt: null,
    kept: true,
    activityGeneration: 0,
    firstEnableGraceVersion: 1
  }
  const failed = new Set<string>()
  let unavailable = true
  const persistence = new AutomationAutoClosePersistence(
    async () => {
      if (unavailable) {
        throw new Error('persistence unavailable')
      }
    },
    failed,
    () => lifecycle
  )
  await expect(persistence.terminal('tab:pane')).resolves.toBe(false)
  expect(failed.has('terminal:tab:pane')).toBe(true)
  unavailable = false
  await expect(persistence.terminal('tab:pane')).resolves.toBe(true)
  expect(failed.has('terminal:tab:pane')).toBe(false)
})

it('restores pending after a duplicate save fails behind a successful save of the same lifecycle', async () => {
  const lifecycle: AutomationRunTerminalAutoClose = {
    paneKey: 'tab:pane',
    workspaceId: 'ws-1',
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    closesAt: null,
    kept: true,
    activityGeneration: 0,
    firstEnableGraceVersion: 1
  }
  const failed = new Set<string>()
  const firstEntered = deferred()
  const releaseFirst = deferred()
  let calls = 0
  const persistence = new AutomationAutoClosePersistence(
    async () => {
      calls += 1
      if (calls === 1) {
        firstEntered.resolve()
        await releaseFirst.promise
      } else {
        throw new Error('duplicate save failed')
      }
    },
    failed,
    () => lifecycle
  )
  const first = persistence.terminal('tab:pane')
  await firstEntered.promise
  const duplicate = persistence.terminal('tab:pane')
  releaseFirst.resolve()
  await expect(first).resolves.toBe(true)
  await expect(duplicate).resolves.toBe(false)
  expect(failed.has('terminal:tab:pane')).toBe(true)
})
