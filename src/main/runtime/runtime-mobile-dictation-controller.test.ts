import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeMobileDictationController } from './speech/runtime-mobile-dictation-controller'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { SttEventSink } from '../speech/stt-service'
import { getDefaultSettings, getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import { MAC_SYSTEM_SPEECH_MODEL_ID } from '../../shared/voice-dictation-selection'
import { MOBILE_DICTATION_RECONNECT_GRACE_MS } from '../../shared/rpc-contract/speech/speech-params'

const speech = vi.hoisted(() => ({
  startDictation: vi.fn(
    async (
      _model: string,
      _sink: SttEventSink,
      _terms: unknown,
      _owner: string,
      _voice: unknown
    ) => {}
  ),
  stopDictation: vi.fn(async (_owner: string, _options: { discard: boolean }) => {}),
  feedAudio: vi.fn(() => false)
}))
vi.mock('../speech/speech-runtime-service', () => ({
  getSpeechModelManager: () => ({ getModelState: async (id: string) => ({ id, status: 'ready' }) }),
  getSpeechSttService: () => speech
}))
vi.mock('../speech/stt-worker-paths', () => ({ hasLocalSpeechRecognizer: () => true }))
vi.mock('./speech/runtime-dictation-terms', () => ({ hostDictationTerms: () => [] }))
vi.mock('../speech/dictation-cleanup-service', () => ({
  cleanUpDictatedText: async () => ({ status: 'skipped' })
}))

function controller(useMacSpeech = true) {
  const settings = getDefaultSettings('/tmp/orca-dictation-test')
  settings.voice = {
    ...getDefaultVoiceSettings(),
    ...settings.voice,
    enabled: true,
    useMacSpeech,
    sttModel: 'whisper-base'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dictionary and speech factories are isolated; the controller reads only settings.
  const store = { getSettings: () => settings } as unknown as RuntimeStore
  return new RuntimeMobileDictationController(() => store)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('phone dictation ownership and reconnect', () => {
  it('uses host Mac speech by default and accepts an explicit phone model choice', async () => {
    const host = controller()
    expect((await host.start({ dictationId: 'one', clientId: 'phone' })).modelId).toBe(
      MAC_SYSTEM_SPEECH_MODEL_ID
    )
    expect(
      (await host.start({ dictationId: 'two', clientId: 'phone', modelId: 'whisper-tiny' })).modelId
    ).toBe('whisper-tiny')
    expect(speech.stopDictation).toHaveBeenCalledWith('mobile:phone:one', { discard: true })
  })

  it('keeps clients with the same dictation id isolated', async () => {
    const host = controller()
    await host.start({ dictationId: 'same', clientId: 'phone-a' })
    await host.start({ dictationId: 'same', clientId: 'phone-b' })
    await host.cancel({ dictationId: 'same', clientId: 'phone-a' })
    expect(speech.stopDictation.mock.calls).toEqual([['mobile:phone-a:same', { discard: true }]])
    expect(() =>
      host.feed({ dictationId: 'same', clientId: 'phone-b', audioBase64: '', sampleRate: 16000 })
    ).not.toThrow()
    expect(() =>
      host.feed({ dictationId: 'same', clientId: 'phone-a', audioBase64: '', sampleRate: 16000 })
    ).toThrow('dictation_stream_not_started')
  })

  it('retains a session for reconnect and refreshes its grace on incoming audio', async () => {
    const host = controller()
    await host.start({ dictationId: 'one', clientId: 'phone' })
    await vi.advanceTimersByTimeAsync(MOBILE_DICTATION_RECONNECT_GRACE_MS - 1)
    expect(speech.stopDictation).not.toHaveBeenCalled()
    host.feed({ dictationId: 'one', clientId: 'phone', audioBase64: '', sampleRate: 16000 })
    await vi.advanceTimersByTimeAsync(MOBILE_DICTATION_RECONNECT_GRACE_MS - 1)
    expect(speech.stopDictation).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(speech.stopDictation).toHaveBeenCalledWith('mobile:phone:one', { discard: true })
  })

  it('returns committed Apple text at finish and rejects foreign cancellation', async () => {
    const host = controller()
    await host.start({ dictationId: 'one', clientId: 'phone' })
    const sink = speech.startDictation.mock.calls[0][1]
    sink({ type: 'final', text: '今日天氣好' })
    await host.cancel({ dictationId: 'one', clientId: 'stranger' })
    expect(speech.stopDictation).not.toHaveBeenCalled()
    expect(await host.finish({ dictationId: 'one', clientId: 'phone' })).toEqual({
      dictationId: 'one',
      text: '今日天氣好'
    })
    expect(speech.stopDictation).toHaveBeenCalledWith('mobile:phone:one', { discard: false })
  })
})
