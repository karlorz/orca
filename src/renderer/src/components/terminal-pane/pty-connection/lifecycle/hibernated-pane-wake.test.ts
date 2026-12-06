import { beforeEach, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { installHibernatedPaneWake, wakeHibernatedPaneIfArmed } from './hibernated-pane-wake'

const state = vi.hoisted(
  (): {
    suppressedPtyExitIds: Record<string, boolean>
    terminalLayoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }>
    ptyIdsByTabId: Record<string, string[]>
    sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord>
  } => ({
    suppressedPtyExitIds: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    sleepingAgentSessionsByPaneKey: {}
  })
)
vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
beforeEach(() => {
  state.suppressedPtyExitIds = {}
  state.terminalLayoutsByTabId = {}
  state.ptyIdsByTabId = {}
  state.sleepingAgentSessionsByPaneKey = {}
})

function fixture() {
  let ptyId: string | null = 'old'
  const transport = { getPtyId: () => ptyId, isConnected: () => ptyId !== null }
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
  let current = record
  const pending = Promise.withResolvers<string | null>()
  const wake = vi.fn(() => pending.promise)
  const transports = new Map([[1, transport]])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this installer reads only identity, transport, sleeping-record lookup and wake fields supplied here.
  const session = {
    disposed: false,
    cacheKey: record.paneKey,
    pane: { id: 1 },
    transport,
    deps: { paneTransportsRef: { current: transports } },
    getSleepingRecordForPane: () => ({ record: current })
  } as unknown as ConnectPanePtySession
  installHibernatedPaneWake(session)
  session.wakeHibernatedAgentPane = wake
  const arm = () => {
    session.hibernatedWakeTarget = { ptyId: 'old', record }
  }
  return {
    session,
    record,
    pending,
    wake,
    transports,
    arm,
    setPty: (value: string | null) => {
      ptyId = value
    },
    currentRecord: () => current,
    setRecord: (value: SleepingAgentSessionRecord) => {
      current = value
    }
  }
}

it('claims a wake synchronously and keeps it claimed while replacement is spawning', async () => {
  const f = fixture()
  f.arm()
  const claims = new Set<string>()
  const key = wakeHibernatedPaneIfArmed(f.session, claims, f.record.paneKey)
  expect(key).toBeTruthy()
  expect(wakeHibernatedPaneIfArmed(f.session, claims, f.record.paneKey)).toBeNull()
  expect(wakeHibernatedPaneIfArmed(f.session, new Set(), f.record.paneKey)).toBe(key)
  expect(f.wake).toHaveBeenCalledTimes(1)
  f.pending.resolve('new')
  await f.pending.promise
})

it('latches the exact wake before kill-exit arms it, then consumes it once', async () => {
  const f = fixture()
  state.suppressedPtyExitIds.old = true
  expect(wakeHibernatedPaneIfArmed(f.session, new Set(), f.record.paneKey)).toBeTruthy()
  expect(f.session.pendingHibernatedWakeTarget).toEqual({ ptyId: 'old', record: f.record })
  expect(f.wake).not.toHaveBeenCalled()
  f.arm()
  f.session.consumeHibernatedAgentWake(undefined, { forceWake: true })
  f.session.consumeHibernatedAgentWake(undefined, { forceWake: true })
  expect(f.wake).toHaveBeenCalledTimes(1)
  f.pending.resolve('new')
  await f.pending.promise
})

it('rejects another pane, replacement PTY, replaced transport and a different conversation', () => {
  const f = fixture()
  f.arm()
  expect(
    wakeHibernatedPaneIfArmed(f.session, undefined, 'other:11111111-1111-4111-8111-111111111111')
  ).toBeNull()
  f.setPty('new')
  expect(wakeHibernatedPaneIfArmed(f.session, undefined, f.record.paneKey)).toBeNull()
  f.setPty('old')
  f.arm()
  f.transports.delete(1)
  expect(wakeHibernatedPaneIfArmed(f.session, undefined, f.record.paneKey)).toBeNull()
  expect(f.wake).not.toHaveBeenCalled()
  const other = fixture()
  other.arm()
  other.setRecord({ ...other.record, providerSession: { key: 'session_id', id: 'other' } })
  expect(wakeHibernatedPaneIfArmed(other.session, undefined, other.record.paneKey)).toBeNull()
  expect(other.wake).not.toHaveBeenCalled()
})

it('accepts a recaptured record for the same conversation and retries a failed spawn', async () => {
  const f = fixture()
  f.arm()
  f.setRecord({ ...f.record, capturedAt: 2 })
  expect(wakeHibernatedPaneIfArmed(f.session, undefined, f.record.paneKey)).toBeTruthy()
  f.pending.resolve(null)
  await vi.waitFor(() => expect(f.session.hibernatedWakeInFlightClaimKey).toBeNull())
  expect(f.session.hibernatedWakeTarget).toEqual({ ptyId: 'old', record: f.record })
  expect(f.session.hibernatedWakeInFlightClaimKey).toBeNull()
  expect(wakeHibernatedPaneIfArmed(f.session, undefined, f.record.paneKey)).toBeTruthy()
  expect(f.wake).toHaveBeenCalledTimes(2)
})

it('retries a rejected wake without an unhandled rejection', async () => {
  const f = fixture()
  f.arm()
  wakeHibernatedPaneIfArmed(f.session, undefined, f.record.paneKey)
  f.pending.reject(new Error('host disconnected'))
  await vi.waitFor(() => expect(f.session.hibernatedWakeInFlightClaimKey).toBeNull())
  expect(f.session.hibernatedWakeTarget?.record).toBe(f.record)
})

it.each(['disposed', 'transport', 'pty', 'conversation'] as const)(
  'does not re-arm after failed wake loses %s ownership',
  async (change) => {
    const f = fixture()
    f.arm()
    wakeHibernatedPaneIfArmed(f.session, undefined, f.record.paneKey)
    if (change === 'disposed') {
      f.session.disposed = true
    }
    if (change === 'transport') {
      f.transports.delete(1)
    }
    if (change === 'pty') {
      f.setPty('replacement')
    }
    if (change === 'conversation') {
      f.setRecord({ ...f.record, providerSession: { key: 'session_id', id: 'replacement' } })
    }
    f.pending.resolve(null)
    await vi.waitFor(() => expect(f.session.hibernatedWakeInFlightClaimKey).toBeNull())
    expect(f.session.hibernatedWakeTarget).toBeNull()
  }
)

it('keeps completed worktree sleep passive through repeated reveals until an explicit wake', async () => {
  const f = fixture()
  f.arm()
  expect(f.session.consumeHibernatedAgentWake()).toBeNull()
  expect(f.session.consumeHibernatedAgentWake()).toBeNull()
  expect(f.session.hibernatedWakeTarget?.record).toBe(f.record)
  expect(f.wake).not.toHaveBeenCalled()
  expect(wakeHibernatedPaneIfArmed(f.session, new Set(), f.record.paneKey)).toBeTruthy()
  expect(f.wake).toHaveBeenCalledTimes(1)
  f.pending.resolve('resumed')
  await f.pending.promise
  expect(f.currentRecord()).toBe(f.record)
})

it('never revives an old automatic wake after another terminal replaced its target', () => {
  const f = fixture()
  f.arm()
  f.setPty('replacement')
  expect(f.session.consumeHibernatedAgentWake()).toBeNull()
  expect(f.session.hibernatedWakeTarget).toBeNull()
  f.setPty(null)
  expect(f.session.consumeHibernatedAgentWake()).toBeNull()
  expect(f.wake).not.toHaveBeenCalled()
})
