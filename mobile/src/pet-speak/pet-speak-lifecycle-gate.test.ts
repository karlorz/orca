vi.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 'high' },
  setNotificationChannelAsync: vi.fn(),
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  scheduleNotificationAsync: vi.fn(),
  dismissNotificationAsync: vi.fn()
}))

vi.mock('expo-speech', () => ({
  VoiceQuality: { Default: 'Default', Enhanced: 'Enhanced' },
  getAvailableVoicesAsync: vi.fn(async () => []),
  speak: vi.fn(),
  stop: vi.fn(async () => {})
}))

import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostCatalogEntry } from '../host-catalog/host-profile'

const openHostLogicalClientMock = vi.fn()
const loadHostCatalogMock = vi.fn()
const subscribeToPetSpeakMock = vi.hoisted(() => vi.fn())

vi.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>()
  return {
    default: {
      getItem: vi.fn(async (key: string) => store.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        store.set(key, value)
      }),
      removeItem: vi.fn(async (key: string) => {
        store.delete(key)
      }),
      getAllKeys: vi.fn(async () => Array.from(store.keys())),
      clear: vi.fn(async () => {
        store.clear()
      })
    }
  }
})

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'android', Version: 34 },
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  StyleSheet: {
    create: (styles: unknown) => styles,
    hairlineWidth: 1
  },
  PanResponder: {
    create: () => ({ panHandlers: {} })
  }
}))

vi.mock('../notifications/delivery-policy/notification-permissions', () => ({
  ensureNotificationPermissions: vi.fn(async () => true)
}))

vi.mock('../transport/connection/host-logical-client', () => ({
  openHostLogicalClient: (...args: unknown[]) => openHostLogicalClientMock(...args)
}))
// These voice-session fakes have no RPC surface for the opener's descriptor probe.
vi.mock('../transport/connection/runtime-status-probe', () => ({
  startRuntimeStatusProbe: () => () => {}
}))
vi.mock('../host-catalog/host-store', () => ({
  loadHostCatalog: () => loadHostCatalogMock(),
  loadHosts: () => loadHostCatalogMock()
}))
vi.mock('../diagnostics/connection/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))

vi.mock('./pet-speak-subscription', () => ({
  subscribeToPetSpeak: subscribeToPetSpeakMock
}))

vi.mock('./pet-speech-persist-checklist', () => ({
  syncPetSpeechPersistSettings: vi.fn(async () => {})
}))

import { RpcClientProvider } from '../transport/connection/client-context'
import { PetSpeakRootBridge } from './pet-speak-root-bridge'
import { subscribeToPetSpeak } from './pet-speak-subscription'
import type { PetSpeechPreferences } from './pet-speech-preferences'

type FakeClient = RpcClient & {
  emitState: (state: ConnectionState) => void
}

function makeFakeClient(initialState: ConnectionState): FakeClient {
  let state = initialState
  const listeners = new Set<(state: ConnectionState) => void>()
  return {
    sendRequest: vi.fn(async () => ({
      id: 'rpc-1',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'runtime-1' }
    })),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getActivePath: () => 'lan',
    getPendingPath: () => null,
    isPairingRejected: () => false,
    onConnectionPathChange: () => () => {},
    onStateChange: (listener: (state: ConnectionState) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close: () => {
      state = 'disconnected'
      for (const listener of listeners) {
        listener(state)
      }
    },
    emitState: (nextState: ConnectionState) => {
      state = nextState
      for (const listener of listeners) {
        listener(nextState)
      }
    }
  }
}

function makeProfile(id: string, name: string): HostCatalogEntry {
  return {
    id,
    name,
    endpoint: `${id}.example:7443`,
    publicKeyB64: 'key-1',
    credentialStatus: 'ready',
    profile: {
      id,
      name,
      endpoint: `${id}.example:7443`,
      deviceToken: `token-${id}`,
      publicKeyB64: 'key-1',
      lastConnected: 100
    },
    lastConnected: 100
  }
}

describe('PetSpeakRootBridge Enabled Lifecycle Gate', () => {
  let prefsState: PetSpeechPreferences
  let prefsListeners: Set<(p: PetSpeechPreferences) => void>
  let acquireVoiceSessionMock: ReturnType<typeof vi.fn>
  let releaseVoiceSessionMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    subscribeToPetSpeakMock.mockImplementation(() => vi.fn())
    prefsListeners = new Set()
    prefsState = {
      enabled: false,
      migrationCompleted: false,
      installUuid: 'uuid-1',
      rate: 1,
      captionsEnabled: false,
      captionOffset: { x: 0, y: 0 },
      voiceByLanguage: {},
      persistEnabled: false,
      keepWhenNoHost: false,
      keepHostConnection: false,
      showServiceStatusRow: true,
      overlayWhileSpeaking: false
    }
    acquireVoiceSessionMock = vi.fn(async () => ({ held: true }))
    releaseVoiceSessionMock = vi.fn(async () => {})
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function updatePrefs(next: Partial<PetSpeechPreferences>) {
    prefsState = { ...prefsState, ...next }
    act(() => {
      for (const l of prefsListeners) {
        l({ ...prefsState })
      }
    })
  }

  it('while Disabled (Off), does NOT subscribe, acquire voice session, or hold notification', async () => {
    const clientA = makeFakeClient('connected')
    openHostLogicalClientMock.mockReturnValue(clientA)
    const entries = [makeProfile('host-1', 'Host 1')]
    loadHostCatalogMock.mockResolvedValue(entries)

    let root: { unmount: () => void }
    await act(async () => {
      root = create(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            isAndroid: true,
            loadPreferences: () => Promise.resolve(prefsState),
            subscribePreferences: (l) => {
              prefsListeners.add(l)
              return () => prefsListeners.delete(l)
            },
            acquireVoiceSession: acquireVoiceSessionMock,
            releaseVoiceSession: releaseVoiceSessionMock
          })
        )
      )
      // wait for catalog load to resolve
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(subscribeToPetSpeak).not.toHaveBeenCalled()
    expect(acquireVoiceSessionMock).not.toHaveBeenCalled()

    root.unmount()
  })

  it('Off -> On transition initializes subscription and acquires session', async () => {
    const clientA = makeFakeClient('connected')
    openHostLogicalClientMock.mockReturnValue(clientA)
    const entries = [makeProfile('host-1', 'Host 1')]
    loadHostCatalogMock.mockResolvedValue(entries)

    let root: { unmount: () => void }
    await act(async () => {
      root = create(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            isAndroid: true,
            loadPreferences: () => Promise.resolve(prefsState),
            subscribePreferences: (l) => {
              prefsListeners.add(l)
              return () => prefsListeners.delete(l)
            },
            acquireVoiceSession: acquireVoiceSessionMock,
            releaseVoiceSession: releaseVoiceSessionMock
          })
        )
      )
      // wait for catalog load to resolve
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(subscribeToPetSpeak).not.toHaveBeenCalled()

    // Flip switch to On
    await act(async () => {
      updatePrefs({ enabled: true })
    })

    await vi.waitFor(() => {
      expect(subscribeToPetSpeak).toHaveBeenCalled()
      expect(acquireVoiceSessionMock).toHaveBeenCalled()
    })

    // Flip switch back to Off
    await act(async () => {
      updatePrefs({ enabled: false })
    })

    await vi.waitFor(() => expect(releaseVoiceSessionMock).toHaveBeenCalled())

    root.unmount()
  })

  it('disabling cancels a pending speech retry, unsubscribes, reports status, and releases', async () => {
    vi.useFakeTimers()
    prefsState.enabled = true
    const clientA = makeFakeClient('connected')
    openHostLogicalClientMock.mockReturnValue(clientA)
    loadHostCatalogMock.mockResolvedValue([makeProfile('host-1', 'Host 1')])

    let lifecycleOptions: { onTerminal?: (reason: 'end' | 'error') => void } = {}
    const subscriptionCleanup = vi.fn()
    subscribeToPetSpeakMock.mockImplementation(
      (_client: unknown, options?: { onTerminal?: (reason: 'end' | 'error') => void }) => {
        lifecycleOptions = options ?? {}
        return subscriptionCleanup
      }
    )

    let root: { unmount: () => void }
    await act(async () => {
      root = create(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            isAndroid: true,
            loadPreferences: () => Promise.resolve(prefsState),
            subscribePreferences: (listener) => {
              prefsListeners.add(listener)
              return () => prefsListeners.delete(listener)
            },
            acquireVoiceSession: acquireVoiceSessionMock,
            releaseVoiceSession: releaseVoiceSessionMock
          })
        )
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      lifecycleOptions.onTerminal?.('error')
      await Promise.resolve()
    })
    expect(subscriptionCleanup).toHaveBeenCalledTimes(1)

    await act(async () => {
      updatePrefs({ enabled: false })
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      vi.advanceTimersByTime(60_000)
      await Promise.resolve()
    })

    expect(subscribeToPetSpeakMock).toHaveBeenCalledTimes(1)
    expect(releaseVoiceSessionMock).toHaveBeenCalledTimes(1)
    expect(clientA.sendRequest).toHaveBeenCalledWith('pet.speak.status', expect.any(Object))

    root.unmount()
  })
})
