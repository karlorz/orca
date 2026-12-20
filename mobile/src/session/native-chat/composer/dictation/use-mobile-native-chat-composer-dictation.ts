import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import {
  insertDictationText,
  splitDraftForDictation,
  type MobileDictationAnchor
} from '../../../../dictation/mobile-dictation-text-insertion'
import {
  mobileNativeChatDraftDestination,
  registerMobileNativeChatTextDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatDictationPreviewContext } from './mobile-native-chat-dictation-preview-context'
import { setMobileNativeChatDraftText } from '../drafts/mobile-native-chat-draft-store'

// Only the shared draft store needs a destination. A field with its own writer keeps none: nothing
// would ever close it, and each tab update scans every one held.
function draftWriter(scope: string): (insert: (draft: string) => string) => boolean | void {
  const destination = mobileNativeChatDraftDestination(scope)
  return (insert) => {
    // A retired tab's late dictation must not revive its draft.
    if (!destination.active) {
      return false
    }
    setMobileNativeChatDraftText(destination, insert)
  }
}

// The composer's side of dictation: where its words land, and the grey words heard so far.
export function useMobileNativeChatComposerDictation({
  draftScopeKey,
  value,
  insertDictation,
  placeCaret
}: {
  draftScopeKey: string | null | undefined
  value: string
  insertDictation: ((insert: (draft: string) => string) => boolean | void) | undefined
  placeCaret: (at: number) => void
}) {
  // Dictation lands on the selection the field had when it started, so taps elsewhere while talking don't move it.
  const selectionRef = useRef<MobileDictationAnchor | null>(null)
  const shownScopeRef = useRef(draftScopeKey)
  useLayoutEffect(() => {
    shownScopeRef.current = draftScopeKey
    // Another chat's draft: its selection is unknown until the field reports one.
    selectionRef.current = null
  }, [draftScopeKey])
  useEffect(() => {
    if (!draftScopeKey) {
      return
    }
    const write = insertDictation ?? draftWriter(draftScopeKey)
    const destination = insertDictation ? null : mobileNativeChatDraftDestination(draftScopeKey)
    return registerMobileNativeChatTextDestination(draftScopeKey, () => {
      const anchor = selectionRef.current
      let liveAnchor = anchor
      let lastLiveText: string | null = null
      return {
        scope: draftScopeKey,
        anchor,
        live: (text) => {
          if (destination && !destination.active) {
            return false
          }
          let accepted = false
          const inserted = write((draft) => {
            if (lastLiveText !== null && draft !== lastLiveText) {
              return draft
            }
            const next = insertDictationText(draft, text, liveAnchor)
            liveAnchor = { start: next.caret - text.length, end: next.caret, text: next.text }
            lastLiveText = next.text
            accepted = true
            return next.text
          })
          return inserted !== false && accepted
        },
        insert: (text) => {
          const landed = { caret: 0, text: '' }
          const inserted = write((draft) => {
            const next = insertDictationText(draft, text, anchor)
            landed.caret = next.caret
            landed.text = next.text
            return next.text
          })
          // A reused composer may show another chat by now; only its own draft's caret moves.
          if (inserted !== false && shownScopeRef.current === draftScopeKey) {
            selectionRef.current = { start: landed.caret, end: landed.caret, text: landed.text }
            placeCaret(landed.caret)
          }
          return inserted
        }
      }
    })
  }, [draftScopeKey, insertDictation, placeCaret])
  const heard = useContext(MobileNativeChatDictationPreviewContext)
  const preview =
    heard && heard.scope === (draftScopeKey ?? null)
      ? { ...splitDraftForDictation(value, heard.text, heard.anchor), text: heard.text }
      : null
  return {
    preview,
    /** The field's selection, as a place in the draft. */
    readSelection: (anchor: MobileDictationAnchor) => {
      selectionRef.current = anchor
    }
  }
}
