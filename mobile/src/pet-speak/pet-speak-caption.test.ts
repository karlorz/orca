import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import {
  type TtsAdapter,
  type MediaSessionAdapter,
  type PetSpeechNativeAdapter,
  PetSpeakHandler
} from './pet-speak'
import { PetSpeakRootBridge } from './pet-speak-root-bridge'
import { hidePetSpeakCaptionPreview, showPetSpeakCaptionPreview } from './pet-speak-caption-preview'
import { setPetSpeechCaptionsEnabled } from './pet-speech-preferences'
import { RpcClientProvider } from '../transport/connection/client-context'
import type { HostProfile } from '../transport/types'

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

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', Version: 18 },
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  StyleSheet: {
    create: (styles: unknown) => styles
  },
  PanResponder: {
    create: () => ({ panHandlers: {} })
  }
}))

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

vi.mock('./pet-speech-persist-checklist', () => ({
  syncPetSpeechPersistSettings: vi.fn(async () => {})
}))

vi.mock('./pet-speech-preferences', () => ({
  PET_SPEECH_STORAGE_KEYS: {
    ENABLED: 'orca:petSpeech:enabled',
    MIGRATION_COMPLETED: 'orca:petSpeech:migrationCompleted',
    INSTALL_UUID: 'orca:petSpeech:installUuid',
    RATE: 'orca:petSpeech:rate',
    VOICE_BY_LANGUAGE: 'orca:petSpeech:voiceByLanguage',
    CAPTIONS_ENABLED: 'orca:petSpeech:captionsEnabled',
    CAPTION_OFFSET: 'orca:petSpeech:captionOffset'
  },
  loadPetSpeechPreferences: vi.fn(async () => ({
    enabled: true,
    migrationCompleted: true,
    installUuid: 'test-uuid',
    rate: 1,
    captionsEnabled: false,
    captionOffset: { x: 0, y: 0 },
    voiceByLanguage: { 'yue-HK': 'yue-hk-x-yuc-local' }
  })),
  subscribePetSpeechPreferences: vi.fn((_listener) => {
    return () => {}
  }),
  setPetSpeechCaptionsEnabled: vi.fn(async () => {}),
  setPetSpeechCaptionOffset: vi.fn(async () => {})
}))

vi.mock('../notifications/delivery-policy/notification-permissions', () => ({
  ensureNotificationPermissions: vi.fn(async () => true)
}))

const openHostLogicalClientMock = vi.fn()
const loadHostCatalogMock = vi.fn()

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

describe('PetSpeakHandler onCaption listener (TDD)', () => {
  let mockTts: TtsAdapter
  let mockMediaSession: MediaSessionAdapter
  let captions: Array<{ eventId: string; text: string } | null> = []

  beforeEach(() => {
    captions = []
    mockTts = {
      getAvailableVoices: vi.fn(async () => ['yue-HK', 'zh-HK']),
      speak: vi.fn(async (_text: string, _locale: string) => {})
    }
    mockMediaSession = {
      startSession: vi.fn(async (_text: string) => 'session-1'),
      stopSession: vi.fn(async (_sessionId: string) => {})
    }
  })

  it('shows caption when utterance starts playback and hides (null) on completion', async () => {
    const completion = Promise.withResolvers<void>()
    mockTts.speak = vi.fn(() => completion.promise)
    const handler = new PetSpeakHandler({
      tts: mockTts,
      mediaSession: mockMediaSession,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    const playback = handler.handleEvent({
      type: 'pet.speak',
      text: '你好呀，這是一條測試語音',
      lang: 'yue',
      event_id: 'evt-cap-1'
    })

    await vi.waitFor(() => expect(mockTts.speak).toHaveBeenCalledOnce())
    expect(captions).toEqual([{ eventId: 'evt-cap-1', text: '你好呀，這是一條測試語音' }])
    completion.resolve()
    await playback
    expect(captions).toEqual([{ eventId: 'evt-cap-1', text: '你好呀，這是一條測試語音' }, null])
  })

  it('shows caption when nativeAdapter starts speak and hides on complete', async () => {
    const completion = Promise.withResolvers<'spoken'>()
    const mockNativeAdapter: PetSpeechNativeAdapter = {
      speak: vi.fn(() => completion.promise)
    }

    const handler = new PetSpeakHandler({
      nativeAdapter: mockNativeAdapter,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    const playback = handler.handleEvent({
      type: 'pet.speak',
      text: '原生語音字幕測試',
      lang: 'yue-HK',
      event_id: 'evt-cap-native-1'
    })

    await vi.waitFor(() => expect(mockNativeAdapter.speak).toHaveBeenCalledOnce())
    expect(captions).toEqual([{ eventId: 'evt-cap-native-1', text: '原生語音字幕測試' }])
    completion.resolve('spoken')
    await playback
    expect(captions).toEqual([{ eventId: 'evt-cap-native-1', text: '原生語音字幕測試' }, null])
  })

  it('includes originalText in onCaption when original_text is provided on payload', async () => {
    const handler = new PetSpeakHandler({
      tts: mockTts,
      mediaSession: mockMediaSession,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    await handler.handleEvent({
      type: 'pet.speak',
      text: '你好！我係你嘅桌面寵物。',
      lang: 'yue',
      event_id: 'evt-orig-1',
      original_text: 'Hello! I am your desktop pet.'
    })

    expect(captions).toEqual([
      {
        eventId: 'evt-orig-1',
        text: '你好！我係你嘅桌面寵物。',
        originalText: 'Hello! I am your desktop pet.'
      },
      null
    ])
  })

  it('does NOT show caption for invalid payloads or duplicate event ids', async () => {
    const handler = new PetSpeakHandler({
      tts: mockTts,
      mediaSession: mockMediaSession,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    await handler.handleEvent({
      type: 'pet.speak',
      text: '',
      lang: 'yue',
      event_id: 'evt-empty'
    })

    await handler.handleEvent({
      type: 'pet.speak',
      text: '有效語音',
      lang: 'yue',
      event_id: 'evt-valid-1'
    })

    // Duplicate event_id
    await handler.handleEvent({
      type: 'pet.speak',
      text: '有效語音',
      lang: 'yue',
      event_id: 'evt-valid-1'
    })

    expect(captions).toEqual([{ eventId: 'evt-valid-1', text: '有效語音' }, null])
  })

  it('does NOT show caption if voice is unavailable before playback starts', async () => {
    mockTts.getAvailableVoices = vi.fn(async () => ['en-US'])

    const handler = new PetSpeakHandler({
      tts: mockTts,
      mediaSession: mockMediaSession,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    await handler.handleEvent({
      type: 'pet.speak',
      text: '無粵語語音',
      lang: 'yue',
      event_id: 'evt-unavail-1'
    })

    expect(captions).toEqual([])
  })

  it('does NOT show caption for queue-capacity overflow cancellations', async () => {
    const completion = Promise.withResolvers<void>()
    mockTts.speak = vi.fn(() => completion.promise)

    const handler = new PetSpeakHandler({
      tts: mockTts,
      mediaSession: mockMediaSession,
      maxQueueCapacity: 2,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    const p1 = handler.handleEvent({
      type: 'pet.speak',
      text: '第一條',
      lang: 'yue-HK',
      event_id: 'evt-q-1'
    })
    const p2 = handler.handleEvent({
      type: 'pet.speak',
      text: '第二條',
      lang: 'yue-HK',
      event_id: 'evt-q-2'
    })
    const p3 = handler.handleEvent({
      type: 'pet.speak',
      text: '第三條溢出',
      lang: 'yue-HK',
      event_id: 'evt-q-3'
    })

    await vi.waitFor(() => expect(mockTts.speak).toHaveBeenCalledOnce())
    await p3
    expect(captions.some((caption) => caption?.eventId === 'evt-q-3')).toBe(false)
    completion.resolve()
    await Promise.all([p1, p2, p3])

    // Only evt-q-1 and evt-q-2 were played and showed captions; evt-q-3 was cancelled before play
    expect(captions).toEqual([
      { eventId: 'evt-q-1', text: '第一條' },
      null,
      { eventId: 'evt-q-2', text: '第二條' },
      null
    ])
  })

  it('hides (null) active caption when cancelled or disposed during playback', async () => {
    let speakStartedResolve!: () => void
    const speakStarted = new Promise<void>((resolve) => {
      speakStartedResolve = resolve
    })

    const completion = Promise.withResolvers<void>()
    mockTts.speak = vi.fn(async () => {
      speakStartedResolve()
      await completion.promise
    })

    const handler = new PetSpeakHandler({
      tts: mockTts,
      mediaSession: mockMediaSession,
      onCaption: (caption) => {
        captions.push(caption)
      }
    })

    const p = handler.handleEvent({
      type: 'pet.speak',
      text: '中途取消語音',
      lang: 'yue',
      event_id: 'evt-cancel-cap-1'
    })

    await speakStarted
    expect(captions).toEqual([{ eventId: 'evt-cancel-cap-1', text: '中途取消語音' }])

    handler.cancelInFlightUtterance()
    completion.resolve()
    await p

    expect(captions).toEqual([{ eventId: 'evt-cancel-cap-1', text: '中途取消語音' }, null])
  })
})

describe('PetSpeakRootBridge caption UI rendering (TDD)', () => {
  it('renders caption banner when pet speech event is playing and hides when done', async () => {
    const HOST_A: HostProfile = {
      id: 'host-a',
      name: 'Host A',
      endpoint: 'ws://127.0.0.1:6768',
      deviceToken: 'token-a',
      publicKeyB64: 'key-a',
      credentialStatus: 'valid',
      isConnectable: true,
      lastConnected: 100
    }

    const clientA = {
      sendRequest: vi.fn(),
      subscribe: vi.fn((_method: string, _params: unknown, _cb: unknown) => {
        return () => {}
      }),
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => null,
      getActivePath: () => 'lan',
      getPendingPath: () => null,
      isPairingRejected: () => false,
      onConnectionPathChange: () => () => {},
      onStateChange: () => () => {},
      close: () => {}
    }

    openHostLogicalClientMock.mockReturnValue(clientA)
    loadHostCatalogMock.mockResolvedValue([
      {
        id: HOST_A.id,
        name: HOST_A.name,
        endpoint: HOST_A.endpoint,
        publicKeyB64: HOST_A.publicKeyB64,
        credentialStatus: 'ready',
        profile: HOST_A,
        lastConnected: 100
      }
    ])

    let renderer: ReactTestRenderer | null = null
    await act(async () => {
      renderer = create(createElement(RpcClientProvider, null, createElement(PetSpeakRootBridge)))
      await Promise.resolve()
      await Promise.resolve()
    })

    // Bridge mounted, initially no caption banner rendered
    expect(renderer?.root.findAllByType('Text')).toHaveLength(0)

    await act(async () => {
      renderer?.update(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            captionsEnabled: false,
            caption: { eventId: 'evt-off', text: '不應該顯示' }
          })
        )
      )
      await Promise.resolve()
    })

    expect(renderer?.root.findAllByType('Text')).toHaveLength(0)

    await act(async () => {
      renderer?.update(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            captionsEnabled: true,
            caption: { eventId: 'evt-1', text: '測試字幕顯示' }
          })
        )
      )
      await Promise.resolve()
    })

    const captionText = renderer?.root.findByProps({ testID: 'pet-speak-caption-text' })
    expect(captionText?.props.children).toBe('測試字幕顯示')

    // Cleared caption
    await act(async () => {
      renderer?.update(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            caption: null
          })
        )
      )
      await Promise.resolve()
    })

    expect(renderer?.root.findAllByType('Text')).toHaveLength(0)
  })

  it('shows preview caption even when Live captions is Off, and × hides preview without disabling captions setting', async () => {
    hidePetSpeakCaptionPreview()
    vi.mocked(setPetSpeechCaptionsEnabled).mockClear()
    let renderer: ReactTestRenderer | null = null
    await act(async () => {
      renderer = create(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            captionsEnabled: false,
            caption: null
          })
        )
      )
      await Promise.resolve()
    })

    expect(renderer?.root.findAllByType('Text')).toHaveLength(0)

    // Trigger preview
    await act(async () => {
      showPetSpeakCaptionPreview('Live captions preview — drag, then release')
      await Promise.resolve()
    })

    const captionText = renderer?.root.findByProps({ testID: 'pet-speak-caption-text' })
    expect(captionText?.props.children).toBe('Live captions preview — drag, then release')

    // Tap × on HUD
    const closeBtn = renderer?.root.findByProps({ testID: 'pet-speak-caption-disable' })
    await act(async () => {
      closeBtn?.props.onPress()
      await Promise.resolve()
    })

    // When captions are already Off, setPetSpeechCaptionsEnabled should NOT have been called
    expect(setPetSpeechCaptionsEnabled).not.toHaveBeenCalled()

    // Preview HUD should now be hidden
    expect(renderer?.root.findAllByType('Text')).toHaveLength(0)
  })

  it('when Live captions is On and preview is open, tapping × disables Live captions setting and hides preview', async () => {
    hidePetSpeakCaptionPreview()
    vi.mocked(setPetSpeechCaptionsEnabled).mockClear()
    let renderer: ReactTestRenderer | null = null
    await act(async () => {
      renderer = create(
        createElement(
          RpcClientProvider,
          null,
          createElement(PetSpeakRootBridge, {
            captionsEnabled: true,
            caption: null
          })
        )
      )
      await Promise.resolve()
    })

    // Trigger preview
    await act(async () => {
      showPetSpeakCaptionPreview('Live captions preview — drag, then release')
      await Promise.resolve()
    })

    const captionText = renderer?.root.findByProps({ testID: 'pet-speak-caption-text' })
    expect(captionText?.props.children).toBe('Live captions preview — drag, then release')

    // Tap × on HUD
    const closeBtn = renderer?.root.findByProps({ testID: 'pet-speak-caption-disable' })
    await act(async () => {
      closeBtn?.props.onPress()
      await Promise.resolve()
    })

    // setPetSpeechCaptionsEnabled(false) MUST have been called to disable captions
    expect(setPetSpeechCaptionsEnabled).toHaveBeenCalledWith(false)

    // Preview HUD should now be hidden
    expect(renderer?.root.findAllByType('Text')).toHaveLength(0)
  })
})
