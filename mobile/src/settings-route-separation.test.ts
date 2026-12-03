import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const pushedRoutes: string[] = []
const backCalled: number[] = []

vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: true })
})

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Animated: { View: 'View' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
  ActivityIndicator: 'ActivityIndicator',
  Platform: { OS: 'android', Version: 34 }
}))

vi.mock('@orca/expo-two-way-audio', () => ({
  hasNativeSpeech: () => false,
  addExpoTwoWayAudioEventListener: () => ({ remove() {} }),
  speechAvailability: async () => ({ status: 'unsupported', locale: null }),
  speechDownload: async () => {}
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))

vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }],
  useLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }]
}))

vi.mock('expo-router', () => ({
  useRouter: () => ({
    push: (route: string) => pushedRoutes.push(route),
    back: () => backCalled.push(1)
  }),
  useFocusEffect: vi.fn()
}))

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))

vi.mock('lucide-react-native', () => {
  const Icon = 'Icon'
  return {
    ChevronLeft: Icon,
    ChevronRight: Icon,
    Sparkles: Icon,
    Mic: Icon,
    Play: Icon,
    Info: Icon,
    Bell: Icon,
    Wrench: Icon,
    Shield: Icon,
    LifeBuoy: Icon,
    Globe: Icon,
    MessageSquare: Icon,
    Terminal: Icon,
    KeyRound: Icon,
    Gauge: Icon,
    X: Icon,
    SunMoon: Icon,
    ArrowUpRight: Icon,
    Check: Icon,
    ChevronDown: Icon,
    RefreshCw: Icon
  }
})

vi.mock('../src/app-update/app-update-runtime', () => ({
  installedAppVersion: '0.0.72',
  useAppUpdateState: () => ({ available: false })
}))

vi.mock('./host-credentials/host-credential-cleanup', () => ({
  loadPendingHostCredentialCleanup: vi.fn(async () => ({ ids: [], storageUnreadable: false })),
  subscribePendingHostCredentialCleanup: vi.fn(() => () => {})
}))

vi.mock('./host-catalog/host-store', () => ({
  loadHosts: vi.fn(async () => []),
  peekHosts: vi.fn(() => []),
  retryPendingHostCredentialCleanup: vi.fn(async () => ({
    remainingIds: [],
    storageUnreadable: false
  }))
}))

vi.mock('./settings/settings-host-client-connections', () => ({
  useFocusedSettingsHostClients: vi.fn(() => ({ clients: [], focused: true }))
}))

vi.mock('../src/dictation/use-dictation-setup-poller', () => ({
  useDictationSetupPoller: vi.fn(() => () => {})
}))

vi.mock('../src/dictation/mobile-dictation-setup', () => ({
  fetchDictationSetup: vi.fn(async () => ({
    enabled: true,
    dictationMode: 'toggle',
    selectedModelId: 'm1',
    models: [{ id: 'm1', label: 'Model 1', state: 'ready' }]
  })),
  setDictationConfig: vi.fn(async () => ({})),
  downloadDictationModel: vi.fn(async () => {}),
  deleteDictationModel: vi.fn(async () => {}),
  isModelInFlight: vi.fn(() => false)
}))

vi.mock('./components/controls/MobileSwitch', () => ({ MobileSwitch: 'Switch' }))
vi.mock('./components/motion/use-working-motion', () => ({
  useWorkingSweep: () => ({ style: {}, onLayout: undefined }),
  useWorkingPulse: () => ({ style: {} })
}))
vi.mock('./platform/accessibility/use-reduced-motion', () => ({
  useReducedMotionEnabled: () => false
}))

vi.mock('../src/components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children?: unknown }) => children
}))

vi.mock('./dictation/setup/VoiceModelList', () => ({
  VoiceModelList: () => null
}))

vi.mock('../src/pet-speak/pet-speech-preferences', () => ({
  loadPetSpeechPreferences: vi.fn(async () => ({
    enabled: true,
    migrationCompleted: true,
    installUuid: 'uuid-1',
    rate: 1,
    captionsEnabled: false,
    captionOffset: { x: 0, y: 0 },
    voiceByLanguage: {}
  })),
  subscribePetSpeechPreferences: vi.fn((_cb: unknown) => () => {}),
  setPetSpeechEnabled: vi.fn(async () => {}),
  setPetSpeechCaptionsEnabled: vi.fn(async () => {}),
  setPetSpeechRate: vi.fn(async () => {}),
  setPetSpeechVoiceForLanguage: vi.fn(async () => {}),
  setPetSpeechPersistEnabled: vi.fn(async () => {}),
  setPetSpeechKeepWhenNoHost: vi.fn(async () => {}),
  setPetSpeechKeepHostConnection: vi.fn(async () => {}),
  setPetSpeechShowServiceStatusRow: vi.fn(async () => {}),
  setPetSpeechOverlayWhileSpeaking: vi.fn(async () => {})
}))

vi.mock('../src/pet-speak/pet-speech-persist-checklist', () => ({
  syncPetSpeechPersistSettings: vi.fn(async () => {}),
  loadPetSpeechPersistChecklist: vi.fn(async () => ({
    notificationsGranted: true,
    ignoringBattery: true,
    canOpenDeviceGuard: false,
    canDrawOverlays: false
  })),
  openPetSpeechPersistChecklistItem: vi.fn(async () => {}),
  persistDependentSwitchEnabled: (persistEnabled: boolean) => persistEnabled,
  applyOverlayWhileSpeakingToggle: vi.fn(async () => true)
}))

vi.mock('../src/pet-speak/pet-speech-service', () => ({
  getAvailablePetSpeechVoices: vi.fn(async () => []),
  executeTestVoiceAsync: vi.fn(async () => ({ outcome: 'spoken' })),
  validatePetSpeechVoice: vi.fn(() => ({ valid: true, status: 'valid' })),
  TEST_VOICE_SAMPLES: {
    'yue-HK': {
      spoken: '你好！我係你嘅桌面寵物。今日天氣幾好，我哋一齊處理 123 件事啦！',
      original: 'Hello! I am your desktop pet.'
    },
    'zh-CN': { spoken: '你好！我是你的桌面宠物。' },
    'zh-TW': { spoken: '你好！我是你的桌面寵物。' },
    'en-US': { spoken: 'Hello! I am your desktop pet.' }
  }
}))

import SettingsScreen from '../app/settings'
import VoiceSettingsScreen from '../app/voice-settings'

describe('Root Settings -> Voice and Plugins separation', () => {
  beforeEach(() => {
    pushedRoutes.length = 0
    backCalled.length = 0
    vi.clearAllMocks()
  })

  it('root Settings screen exposes both Voice and Plugins routes', async () => {
    let root: { root: { findAllByType: (type: string) => Array<{ props: { children: unknown } }> } }
    await act(async () => {
      root = create(createElement(SettingsScreen))
      await Promise.resolve()
    })

    const textNodes = root.root.findAllByType('Text')
    const labels = textNodes.flatMap((n) => n.props.children)

    expect(labels).toContain('Voice')
    expect(labels).toContain('Plugins')
  })

  it('VoiceSettingsScreen is isolated and renders dictation settings, not Pet Speech', async () => {
    let root: { root: { findAllByType: (type: string) => Array<{ props: { children: unknown } }> } }
    await act(async () => {
      root = create(createElement(VoiceSettingsScreen))
      await Promise.resolve()
    })

    const textNodes = root.root.findAllByType('Text')
    const labels = textNodes.flatMap((n) => n.props.children)

    expect(labels).toContain('Voice')
    expect(labels).not.toContain('Pet Speech')
  })
})

vi.mock('react-native-reanimated', () => import('./test-support/reanimated-host'))
