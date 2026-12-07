import { beforeEach, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { defersToMainPaneStart } from './main-pane-start-request'

const harness = vi.hoisted(() => {
  const terminalPaneStartsByPaneKey: Record<string, { status: string }> = {}
  return {
    state: { terminalPaneStartsByPaneKey },
    send: vi.fn(
      (_state: unknown, _workspace: string, _command: unknown, _handlers: { apply: () => void }) =>
        true
    ),
    record: vi.fn()
  }
})
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => harness.state } }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: harness.send,
  recordLayoutApply: harness.record
}))
vi.mock('./main-starts-pane', () => ({ mainStartsPane: () => true }))
vi.mock('./main-pane-start-wait', () => ({
  waitsForMainPaneStart: () => false,
  adoptMainBinding: () => {},
  showPaneStartFailure: () => {}
}))
vi.mock('../reattach/deferred-session-reattach-connect', () => ({
  startDeferredSessionReattach: vi.fn()
}))
vi.mock('../instrumentation/pty-connect-diagnostics', () => ({
  recordPtyConnectDiagnostic: () => {}
}))
beforeEach(() => {
  vi.clearAllMocks()
  harness.state.terminalPaneStartsByPaneKey = {}
})

it('holds a hidden sleeping pane for reveal, asks main once and never records a second wake', () => {
  const key = 'tab:11111111-1111-4111-8111-111111111111'
  harness.state.terminalPaneStartsByPaneKey[key] = { status: 'sleeping' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start-request gate reads only cache identity, visibility, pane id and disposal state.
  const session = {
    cacheKey: key,
    pane: { id: 1 },
    deps: { worktreeId: 'workspace', isVisibleRef: { current: false } },
    disposed: false
  } as unknown as ConnectPanePtySession
  const attach = vi.fn()
  expect(defersToMainPaneStart(session, attach)).toBe(true)
  expect(harness.send).not.toHaveBeenCalled()
  session.mainPaneStartOnReveal()
  expect(session.mainPaneStartOnReveal).toBeNull()
  expect(harness.send).toHaveBeenCalledExactlyOnceWith(
    harness.state,
    'workspace',
    {
      type: 'startPane',
      tabId: 'tab',
      paneKey: key
    },
    expect.any(Object)
  )
  harness.send.mock.calls[0][3].apply()
  expect(attach).toHaveBeenCalledTimes(1)
  expect(harness.record).not.toHaveBeenCalled()
  expect(harness.state.terminalPaneStartsByPaneKey[key]).toEqual({ status: 'sleeping' })
})
