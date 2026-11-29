import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import { installRelayHost } from './relay-host-install'

const mocks = vi.hoisted(() => ({
  ensure: vi.fn<() => Promise<boolean>>(),
  suspend: vi.fn(),
  stopWatching: vi.fn()
}))
vi.mock('./desktop-relay-service-installer', () => ({
  createDesktopRelayServiceInstaller: () => ({
    ensure: mocks.ensure,
    authChanged: mocks.ensure,
    suspend: mocks.suspend
  })
}))
vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  onTeamFeatureBlockChanged: () => mocks.stopWatching
}))

function host(isFenced = () => false) {
  const setInstaller = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host only registers the pairing installer/provider on this boundary.
  const runtimeRpc = {
    setMobileRelayPairingProviderInstaller: setInstaller,
    setMobileRelayPairingProvider: vi.fn()
  } as unknown as OrcaRuntimeRpcServer
  const relay = installRelayHost({
    runtimeRpc,
    userDataPath: '/unused-test-profile',
    appVersion: '1.4.282-0',
    whenNetworkReady: Promise.resolve(),
    isFenced,
    onStatus: vi.fn()
  })
  return { relay, setInstaller }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.ensure.mockReset().mockResolvedValue(false)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('relay host installation retry', () => {
  it('returns immediately and retries on the bounded 1/5/15/60 second schedule', async () => {
    const calledAt: number[] = []
    const start = Date.now()
    mocks.ensure.mockImplementation(async () => {
      calledAt.push(Date.now() - start)
      return false
    })
    const { relay, setInstaller } = host()
    expect(setInstaller).toHaveBeenCalledWith(expect.any(Function))
    await vi.advanceTimersByTimeAsync(81_000)
    expect(calledAt).toEqual([0, 1_000, 6_000, 21_000, 81_000])
    await vi.advanceTimersByTimeAsync(600_000)
    expect(mocks.ensure).toHaveBeenCalledTimes(5)
    expect(vi.getTimerCount()).toBe(0)
    relay.stop()
  })

  it('stops retrying after installation succeeds', async () => {
    mocks.ensure.mockResolvedValueOnce(false).mockResolvedValue(true)
    const { relay } = host()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(mocks.ensure).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    relay.stop()
  })

  it.each(['quitting', 'sign-out', 'stop'] as const)(
    'cancels pending work on %s',
    async (reason) => {
      let quitting = false
      const { relay, setInstaller } = host(() => quitting)
      await vi.advanceTimersByTimeAsync(0)
      if (reason === 'quitting') {
        quitting = true
      }
      if (reason === 'sign-out') {
        relay.signOutStarted()
      }
      if (reason === 'stop') {
        relay.stop()
      }
      await vi.advanceTimersByTimeAsync(600_000)
      expect(mocks.ensure).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
      if (reason === 'stop') {
        expect(setInstaller).toHaveBeenLastCalledWith(null)
        expect(mocks.stopWatching).toHaveBeenCalledOnce()
      } else {
        relay.stop()
      }
    }
  )
})
