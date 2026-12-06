vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false })
})
// Preferences reach a file-backed store; its native module is not part of this unit.
vi.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }))
import { ensureDesktopNotificationChannel } from './foreground-delivery/desktop-notification-channel'
vi.mock('./foreground-delivery/desktop-notification-channel', () => ({
  ensureDesktopNotificationChannel: vi.fn(async () => {})
}))
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  attachPushRegistration,
  resetPushRegistrationForTests,
  setRemotePushEnabled,
  startPushTokenSync,
  unregisterPushForRemovedHost
} from './push-registration'
import { NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY as NOTIFICATIONS_REMOTE_PUSH_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { addPushTokenListener, getDevicePushToken } from './push-registration/push-token'
import type { MobilePushToken } from './push-registration/push-token'

import AsyncStorage from '@react-native-async-storage/async-storage'
import { removeHost } from '../host-catalog/host-store'
import { removeHostAndCloseClient } from '../host-catalog/host-removal-lifecycle'
// Removal also retires per-host caches; the unit under test is push unregistration, so stub the rest.
vi.mock('../host-descriptors/direct-pairing-installations', () => ({
  forgetHostInstallation: vi.fn()
}))
vi.mock('../diagnostics/connection/persisted-connection-log-store', () => ({
  discardConnectionLogs: async () => undefined
}))
vi.mock('../device-store/device-store', () => ({ wipeHostStore: async () => undefined }))
vi.mock('./notification-reconnect-catchup', () => ({
  clearWatermark: async () => undefined,
  forgetHostNotificationSession: vi.fn()
}))
vi.mock('../pet-speak/pet-speak-watermark', () => ({
  clearPetSpeakWatermark: async () => undefined
}))
vi.mock('../query/native-query-persistence', () => ({ forgetNativeHostQueries: vi.fn() }))
vi.mock('../host-descriptors/host-descriptor-store', () => ({ forgetHostDescriptor: vi.fn() }))
vi.mock('../bots/kept-server-bot-listings', () => ({ forgetKeptBots: vi.fn() }))
vi.mock('../bots/bot-avatar-uploads', () => ({ forgetBotAvatarClients: vi.fn() }))
vi.mock('../host-screen/identity/updates/host-agent-cli-updates', () => ({
  forgetHostAgentCliUpdates: vi.fn()
}))
vi.mock('../host-screen/identity/updates/host-orca-update', () => ({
  forgetHostOrcaUpdate: vi.fn()
}))
vi.mock('../host-screen/identity/updates/host-managed-server-update', () => ({
  forgetManagedServerUpdates: vi.fn()
}))
vi.mock('../host-screen/identity/updates/host-orca-update-transport', () => ({
  hostOrcaUpdateKeyOwnedBy: () => false
}))
const queryClient = {} as never
vi.mock('../host-catalog/host-store', () => ({ removeHost: vi.fn() }))
vi.mock('../mobile-web-shell/generations/removed-host-shell-cache', () => ({
  forgetHostUpdateFailures: async () => undefined,
  deleteHostPageCache: async () => undefined
}))
vi.mock('./push-registration/mobile-push-lease-renewal', () => ({
  startMobilePushLeaseRenewal: () => () => {}
}))

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value)
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key)
    })
  }
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: vi.fn() }) },
  Platform: { OS: 'ios' }
}))
vi.mock('./push-registration/app-icon-badge', () => ({ clearAppIconBadge: vi.fn(async () => {}) }))
vi.mock('./push-registration/push-token', () => ({
  getDevicePushToken: vi.fn(),
  addPushTokenListener: vi.fn()
}))
const token: MobilePushToken = {
  platform: 'ios',
  token: 'a'.repeat(64),
  apnsEnvironment: 'sandbox'
}
const records = () => JSON.parse(storage.get('orca:remotePushHostRegistrations') ?? '{}')
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function reply(result: unknown) {
  return { id: 'reply', ok: true, result, _meta: { runtimeId: 'runtime-1' } }
}
function client(register: () => Promise<unknown> = async () => reply({ registered: true })) {
  return {
    sendRequest: vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return reply({ capabilities: [NOTIFICATIONS_REMOTE_PUSH_CAPABILITY] })
      }
      if (method === 'notifications.registerPush') {
        return register()
      }
      return reply({ unregistered: true })
    })
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  resetPushRegistrationForTests()
  storage.clear()
  storage.set('orca:pushServiceNotificationsEnabled', 'true')
  vi.mocked(getDevicePushToken).mockResolvedValue(token)
  vi.mocked(addPushTokenListener).mockReturnValue(() => {})
  vi.mocked(removeHost).mockReset()
})

afterEach(() => vi.useRealTimers())

it('does not resurrect a removed host when its registration response arrives late', async () => {
  const pending = deferred<unknown>()
  const connection = client(() => pending.promise)
  attachPushRegistration('host', connection as never)
  await vi.waitFor(() =>
    expect(connection.sendRequest).toHaveBeenCalledWith(
      'notifications.registerPush',
      expect.anything(),
      expect.anything()
    )
  )
  const removal = unregisterPushForRemovedHost('host')
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.unregisterPush'
  )
  pending.resolve(reply({ registered: true }))
  await removal
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(records().registeredHostIds).toEqual([])
  expect(records().pendingUnregisterHostIds).toEqual([])
})

it('does not start registration after removal while native token lookup was pending', async () => {
  const pending = deferred<MobilePushToken | null>()
  vi.mocked(getDevicePushToken).mockReturnValueOnce(pending.promise)
  const connection = client()
  attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(getDevicePushToken).toHaveBeenCalled())
  await unregisterPushForRemovedHost('host')
  pending.resolve(token)
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.registerPush'
  )
})

it('does not register with stale consent after the user disables notifications during token lookup', async () => {
  const pending = deferred<MobilePushToken | null>()
  vi.mocked(getDevicePushToken).mockReturnValueOnce(pending.promise)
  const connection = client()
  attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(getDevicePushToken).toHaveBeenCalled())
  const disabled = setRemotePushEnabled(false)
  pending.resolve(token)
  await disabled
  await vi.waitFor(() =>
    expect(connection.sendRequest.mock.calls.map(([method]) => method)).toContain(
      'notifications.unregisterPush'
    )
  )
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.registerPush'
  )
})

it('waits for notification channel readiness before requesting a token', async () => {
  const pending = deferred<void>()
  vi.mocked(ensureDesktopNotificationChannel).mockReturnValueOnce(pending.promise)
  const connection = client()
  attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(ensureDesktopNotificationChannel).toHaveBeenCalled())
  expect(getDevicePushToken).not.toHaveBeenCalled()
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.registerPush'
  )
  pending.resolve()
  await vi.waitFor(() =>
    expect(connection.sendRequest.mock.calls.map(([method]) => method)).toContain(
      'notifications.registerPush'
    )
  )
})

it('completes disable while native token acquisition remains unresolved, and rejects late tokens', async () => {
  vi.useFakeTimers()
  storage.set(
    'orca:remotePushHostRegistrations',
    JSON.stringify({
      registeredHostIds: ['host'],
      pendingUnregisterHostIds: []
    })
  )
  const pending = deferred<MobilePushToken | null>()
  vi.mocked(getDevicePushToken).mockReturnValueOnce(pending.promise)
  const connection = client()
  const stop = startPushTokenSync()
  attachPushRegistration('host', connection as never)
  await vi.advanceTimersByTimeAsync(0)
  expect(getDevicePushToken).toHaveBeenCalledOnce()
  await setRemotePushEnabled(false)
  expect(records().pendingUnregisterHostIds).toEqual(['host'])
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.unregisterPush'
  )
  await vi.advanceTimersByTimeAsync(2_000)
  expect(storage.get('orca:pushServiceNotificationsEnabled')).toBe('false')
  expect(records()).toEqual({ registeredHostIds: [], pendingUnregisterHostIds: [] })
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).toContain(
    'notifications.unregisterPush'
  )
  pending.resolve(token)
  vi.mocked(addPushTokenListener).mock.calls[0]![0](token)
  await vi.advanceTimersByTimeAsync(0)
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.registerPush'
  )
  stop()
})

it('restores registration without reconnect after metadata removal fails, retaining detach ownership', async () => {
  const connection = client()
  const detach = attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  vi.mocked(removeHost).mockRejectedValueOnce(new Error('metadata failure'))
  const close = vi.fn()
  await expect(removeHostAndCloseClient('host', close, queryClient)).rejects.toThrow(
    'metadata failure'
  )
  expect(close).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).toEqual([
    'status.get',
    'notifications.registerPush',
    'notifications.unregisterPush',
    'status.get',
    'notifications.registerPush'
  ])
  detach()
  connection.sendRequest.mockClear()
  await setRemotePushEnabled(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(connection.sendRequest).not.toHaveBeenCalled()
})

it('does not revive a connection detached while metadata removal was pending', async () => {
  const connection = client()
  const detach = attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  const commit = deferred<void>()
  vi.mocked(removeHost).mockImplementationOnce(async () => {
    await commit.promise
    throw new Error('metadata failure')
  })
  const removal = expect(removeHostAndCloseClient('host', vi.fn(), queryClient)).rejects.toThrow(
    'metadata failure'
  )
  await vi.waitFor(() => expect(removeHost).toHaveBeenCalled())
  detach()
  connection.sendRequest.mockClear()
  commit.resolve()
  await removal
  await setRemotePushEnabled(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(connection.sendRequest).not.toHaveBeenCalled()
})

it('retires late registration ownership before a failed removal restores a fresh registration', async () => {
  const oldRegister = deferred<unknown>()
  const newRegister = deferred<unknown>()
  const register = vi
    .fn()
    .mockReturnValueOnce(oldRegister.promise)
    .mockReturnValue(newRegister.promise)
  const connection = client(register)
  attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
  vi.mocked(removeHost).mockRejectedValueOnce(new Error('metadata failure'))
  const removal = expect(removeHostAndCloseClient('host', vi.fn(), queryClient)).rejects.toThrow(
    'metadata failure'
  )
  expect(connection.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
    'notifications.unregisterPush'
  )
  oldRegister.resolve(reply({ registered: true }))
  await removal
  await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(2))
  expect(records().registeredHostIds).toEqual([])
  newRegister.resolve(reply({ registered: true }))
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
})

it('still commits removal when unregister and cleanup storage fail', async () => {
  const connection = client()
  attachPushRegistration('host', connection as never)
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  connection.sendRequest.mockRejectedValueOnce(new Error('socket closed'))
  vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk full'))
  const close = vi.fn()
  await removeHostAndCloseClient('host', close, queryClient)
  expect(removeHost).toHaveBeenCalledWith('host')
  expect(close).toHaveBeenCalledWith('host')
})
