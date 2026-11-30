import { afterEach, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isPaneSpawnDeferred } from '../../session-restore/spawn-deferral/pane-spawn-deferral-registry'
import {
  deferHiddenAgentResume,
  noteHiddenAgentResumePtyEnded,
  releaseHiddenAgentResumeHold
} from './hidden-agent-resume-deferral'

const requested = vi.hoisted(() => ({ value: false }))
vi.mock('@/lib/agent-session/resume/sleeping-agent-wake-requests', () => ({
  takeSleepingAgentWakeRequest: () => {
    const value = requested.value
    requested.value = false
    return value
  }
}))
vi.mock('../reattach/deferred-session-reattach-connect', () => ({
  startDeferredSessionReattach: vi.fn()
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  requested.value = false
})

function fixture() {
  let ptyId: string | null = null
  const record: SleepingAgentSessionRecord = {
    paneKey: 'tab:11111111-1111-4111-8111-111111111111',
    tabId: 'tab',
    worktreeId: 'workspace',
    agent: 'codex',
    providerSession: { key: 'session_id', id: 'conversation' },
    state: 'done',
    origin: 'worktree-sleep',
    prompt: '',
    capturedAt: 1,
    updatedAt: 1
  }
  const pending = Promise.withResolvers<string | null>()
  const wake = vi.fn(() => pending.promise)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the deferral reads only these lifecycle/transport fields; no PTY or process is launched.
  const session = {
    disposed: false,
    deps: { isVisibleRef: { current: false } },
    transport: { getPtyId: () => ptyId },
    wakeHibernatedAgentPane: wake,
    hiddenAgentResumeReleased: false,
    hiddenAgentResumeHeldTarget: null,
    hiddenAgentResumeHold: null,
    hiddenAgentResumeHoldKey: null,
    hibernatedWakeTarget: null,
    hibernatedWakeInFlightClaimKey: null,
    transportConnectInFlightSince: null,
    pendingSpawnKey: record.paneKey
  } as unknown as ConnectPanePtySession
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deferral only reads the saved record and optional cancellation flag from startup.
  const startup = {
    sleepingRecordEntry: { paneKey: record.paneKey, record }
  } as ColdRestoreAgentResumeStartup
  cleanups.push(() => releaseHiddenAgentResumeHold(session))
  return {
    session,
    startup,
    record,
    pending,
    wake,
    setPty: (id: string) => {
      ptyId = id
    }
  }
}

it('owns a hidden record while armed and throughout wake and reattach fallback', async () => {
  const f = fixture()
  expect(deferHiddenAgentResume(f.session, f.startup)).toBe(true)
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(true)
  const wake = f.session.hibernatedWakeTarget?.wake
  expect(wake).toBeDefined()
  f.session.hibernatedWakeTarget = null
  f.session.hibernatedWakeInFlightClaimKey = 'conversation'
  const result = wake?.()
  expect(f.session.hiddenAgentResumeReleased).toBe(true)
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(true)
  f.pending.resolve('reattaching')
  await result
  f.session.hibernatedWakeInFlightClaimKey = null
  f.session.transportConnectInFlightSince = 1
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(true)
  f.setPty('bound')
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(false)
  noteHiddenAgentResumePtyEnded(f.session)
  expect(f.session.hiddenAgentResumeHeldTarget).toBeNull()
  expect(f.session.hiddenAgentResumeReleased).toBe(false)
})

it('keeps explicit background authorization released through later startup fallback', () => {
  const f = fixture()
  requested.value = true
  expect(deferHiddenAgentResume(f.session, f.startup)).toBe(false)
  expect(deferHiddenAgentResume(f.session, f.startup)).toBe(false)
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(false)
  expect(f.wake).not.toHaveBeenCalled()
})

it('releases the hold only after the resumed terminal binds', async () => {
  const f = fixture()
  deferHiddenAgentResume(f.session, f.startup)
  const result = f.session.hibernatedWakeTarget?.wake?.()
  f.setPty('bound')
  f.pending.resolve('bound')
  await result
  expect(f.session.hiddenAgentResumeHeldTarget).toBeNull()
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(false)
})

it('ignores an unrelated old exit while its hidden wake is still armed', () => {
  const f = fixture()
  deferHiddenAgentResume(f.session, f.startup)
  noteHiddenAgentResumePtyEnded(f.session)
  expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(true)
})

it.each(['working', 'done'] as const)(
  'holds a quit record (%s) until its wake binds a terminal',
  async (state) => {
    const f = fixture()
    f.record.origin = 'quit'
    f.record.state = state
    expect(deferHiddenAgentResume(f.session, f.startup)).toBe(true)
    expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(true)
    expect(f.wake).not.toHaveBeenCalled()
    const wake = f.session.hibernatedWakeTarget?.wake?.()
    expect(f.wake).toHaveBeenCalledTimes(1)
    f.setPty('resumed')
    f.pending.resolve('resumed')
    await wake
    expect(isPaneSpawnDeferred(f.record.paneKey)).toBe(false)
  }
)
