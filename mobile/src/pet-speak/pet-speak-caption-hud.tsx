import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type PanResponderGestureState
} from 'react-native'
import {
  PET_SPEECH_STORAGE_KEYS,
  loadPetSpeechPreferences,
  setPetSpeechCaptionOffset
} from './pet-speech-preferences'
import type { PetSpeakCaption } from './pet-speak-types'
import { splitCaptionHighlight, type CaptionHighlightRange } from './pet-speak-caption-highlight'
import { findActiveSentenceIndex, splitCaptionSentences } from './pet-speak-caption-sentences'

export const CAPTION_OFFSET_STORAGE_KEY = PET_SPEECH_STORAGE_KEYS.CAPTION_OFFSET
export const CAPTION_HUD_FONT_SIZE = 18
export const CAPTION_HUD_DEFAULT_TOP = 56

type CaptionOffset = { x: number; y: number }

export interface PetSpeakCaptionHudProps {
  caption: PetSpeakCaption
  highlightRange?: CaptionHighlightRange | null
  onDisable?: () => void
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999
  },
  pill: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '92%',
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    gap: 10
  },
  textColumn: {
    flexShrink: 1
  },
  text: {
    flexShrink: 1,
    color: '#ffffff',
    fontSize: CAPTION_HUD_FONT_SIZE,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 24
  },
  originalText: {
    flexShrink: 1,
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 13,
    fontWeight: '400',
    textAlign: 'center',
    lineHeight: 18,
    marginTop: 4
  },
  highlighted: {
    backgroundColor: 'rgba(255, 214, 10, 0.55)',
    color: '#FFD60A',
    borderRadius: 3
  },
  close: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center'
  },
  closeLabel: {
    color: 'rgba(255, 255, 255, 0.85)',
    fontSize: 16,
    lineHeight: 18,
    fontWeight: '700'
  }
})

export function PetSpeakCaptionHud(props: PetSpeakCaptionHudProps): ReactElement {
  const t = useMobileTranslation()

  const [offset, setOffset] = useState<CaptionOffset | null>(null)
  const offsetRef = useRef<CaptionOffset>({ x: 0, y: 0 })
  const startRef = useRef<CaptionOffset>({ x: 0, y: 0 })

  const applyOffset = (next: CaptionOffset): void => {
    offsetRef.current = next
    setOffset(next)
  }

  useEffect(() => {
    let active = true
    void loadPetSpeechPreferences().then((prefs) => {
      if (!active) {
        return
      }
      applyOffset(prefs.captionOffset)
    })
    return () => {
      active = false
    }
  }, [])

  const persistOffset = (next: CaptionOffset): void => {
    applyOffset(next)
    void setPetSpeechCaptionOffset(next)
  }

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (
          _evt: GestureResponderEvent,
          gesture: PanResponderGestureState
        ) => Math.abs(gesture.dx) > 4 || Math.abs(gesture.dy) > 4,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          startRef.current = offsetRef.current
        },
        onPanResponderMove: (_evt, gesture) => {
          applyOffset({
            x: startRef.current.x + gesture.dx,
            y: startRef.current.y + gesture.dy
          })
        },
        onPanResponderRelease: (_evt, gesture) => {
          persistOffset({
            x: startRef.current.x + gesture.dx,
            y: startRef.current.y + gesture.dy
          })
        }
      }),
    []
  )

  const originalText = props.caption.originalText?.trim() ?? ''
  const sentences = useMemo(() => splitCaptionSentences(props.caption.text), [props.caption.text])
  const activeSentenceIndex = useMemo(
    () => findActiveSentenceIndex(sentences, props.highlightRange),
    [sentences, props.highlightRange]
  )
  const activeSentence = sentences[activeSentenceIndex]
  const displayedText = activeSentence ? activeSentence.text : props.caption.text

  // Map global highlight range to sentence-local range if active sentence exists
  const localHighlightRange = useMemo<CaptionHighlightRange | null>(() => {
    if (!props.highlightRange || !activeSentence) {
      return props.highlightRange ?? null
    }
    const relStart = props.highlightRange.start - activeSentence.start
    const relEnd = props.highlightRange.end - activeSentence.start
    if (relEnd <= 0 || relStart >= displayedText.length) {
      return null
    }
    return {
      start: Math.max(0, relStart),
      end: Math.min(displayedText.length, relEnd)
    }
  }, [props.highlightRange, activeSentence, displayedText])

  const spokenSegments = splitCaptionHighlight(displayedText, localHighlightRange)

  return (
    <View style={styles.overlay} pointerEvents="box-none" testID="pet-speak-caption-overlay">
      {offset ? (
        <View
          style={[
            styles.pill,
            {
              top: CAPTION_HUD_DEFAULT_TOP + offset.y,
              left: 16 + offset.x
            }
          ]}
          pointerEvents="auto"
          testID="pet-speak-caption-pill"
          {...panResponder.panHandlers}
        >
          <View style={styles.textColumn}>
            <Text
              style={styles.text}
              numberOfLines={sentences.length <= 1 ? 3 : 2}
              testID="pet-speak-caption-text"
            >
              {spokenSegments.length === 1 && !spokenSegments[0]?.highlighted
                ? displayedText
                : spokenSegments.map((segment) => (
                    <Text
                      key={`${segment.start}-${segment.highlighted ? 'h' : 'n'}`}
                      style={segment.highlighted ? [styles.text, styles.highlighted] : styles.text}
                      testID={segment.highlighted ? 'pet-speak-caption-karaoke' : undefined}
                    >
                      {segment.text}
                    </Text>
                  ))}
            </Text>
            {originalText ? (
              <Text
                style={styles.originalText}
                numberOfLines={4}
                testID="pet-speak-caption-original"
              >
                {originalText}
              </Text>
            ) : null}
          </View>
          {props.onDisable ? (
            <Pressable
              accessibilityLabel={t(
                'fork.pet.speak.caption.hud.6a62456c55',
                'Turn off live captions'
              )}
              hitSlop={8}
              onPress={props.onDisable}
              style={styles.close}
              testID="pet-speak-caption-disable"
            >
              <Text style={styles.closeLabel}>×</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
