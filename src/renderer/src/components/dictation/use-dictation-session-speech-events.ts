import type { RefObject } from 'react'
import type { DictationSession, DictationSessionEvent } from './dictation-session-machine'
import type { DictationKeptRecording } from './dictation-kept-recording'
import type { DictationStoppedSessions } from './dictation-stopped-sessions'
import { NO_DICTATION_LIVE_TEXT, type DictationLiveText } from '@/store/slices/dictation/dictation'
import { showSpeechErrorToast, type DictationFailureKind } from './dictation-toasts'
import { useDictationSpeechEvents } from './use-dictation-speech-events'

export function useDictationSessionSpeechEvents({
  sessionRef,
  liveSessionRef,
  keptRef,
  deliverRef,
  stoppedSessions,
  setLiveText,
  dispatch,
  stopDictation,
  stopCapture,
  discardBufferedAudio,
  showFailure
}: {
  sessionRef: RefObject<DictationSession>
  liveSessionRef: RefObject<{ sessionId: string; tentative: string } | null>
  keptRef: RefObject<DictationKeptRecording | null>
  deliverRef: RefObject<((text: string) => void) | null>
  stoppedSessions: DictationStoppedSessions
  setLiveText: (text: DictationLiveText) => void
  dispatch: (event: DictationSessionEvent) => DictationSession
  stopDictation: () => Promise<void>
  stopCapture: () => void
  discardBufferedAudio: () => void
  showFailure: (kind: DictationFailureKind | null, showToast: () => void) => void
}): void {
  useDictationSpeechEvents({
    currentSessionId: () => sessionRef.current.sessionId,
    onLiveText: (text) => {
      const live = liveSessionRef.current
      if (live?.sessionId === sessionRef.current.sessionId) {
        if (text.tentative) {
          live.tentative = text.tentative
        }
        if (keptRef.current?.deliver.partial(text.tentative)) {
          setLiveText(NO_DICTATION_LIVE_TEXT)
          return
        }
      }
      setLiveText(text)
    },
    onFinal: (text) => {
      dispatch({ type: 'final-text' })
      if (liveSessionRef.current) {
        liveSessionRef.current.tentative = ''
      }
      deliverRef.current?.(text)
    },
    onStopped: (sessionId) => {
      stoppedSessions.record(sessionId)
      if (
        liveSessionRef.current?.sessionId === sessionId &&
        sessionRef.current.sessionId === sessionId &&
        (sessionRef.current.phase === 'listening' || sessionRef.current.phase === 'starting')
      ) {
        void stopDictation()
      }
    },
    onError: (sessionId, error) => {
      liveSessionRef.current = null
      const { run } = dispatch({ type: 'abandon' })
      stopCapture()
      discardBufferedAudio()
      void (async () => {
        await window.api.speech.stopDictation(sessionId).catch(() => undefined)
        await stoppedSessions.wait(sessionId)
        if (sessionRef.current.run !== run) {
          return
        }
        showFailure('transcribe', () => showSpeechErrorToast(error))
      })()
    }
  })
}
