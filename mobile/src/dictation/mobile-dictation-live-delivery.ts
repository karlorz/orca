import type { MobileDictationLiveSnapshot } from '../hooks/mobile-dictation-session-state'
import {
  computeMobileLivePtyPayload,
  resolveMobileLiveSpoken
} from '../session/mobile-dictation-live-apply'

// One delivery belongs to the destination captured at Start, through navigation and retries.
export function createMobileDictationLiveDelivery(target: {
  replaceChat?: (text: string) => boolean
  sendTerminal?: (bytes: string) => Promise<boolean>
}) {
  let revision = 0
  let dictationId: string | undefined
  const retiredIds = new Set<string>()
  let spoken = ''
  let applied = false
  let failed = false
  let cancelled = false
  let chain = Promise.resolve()
  let final: Promise<'unused' | 'inserted' | 'failed' | 'cancelled'> | undefined
  const apply = (text: string): boolean => {
    if (failed || cancelled) {
      return false
    }
    if (target.replaceChat) {
      const inserted = target.replaceChat(text)
      failed = !inserted
      applied ||= inserted
      if (inserted) {
        spoken = text
      }
      return inserted
    }
    const sendTerminal = target.sendTerminal
    if (!sendTerminal) {
      return false
    }
    applied ||= text.length > 0
    chain = chain.then(async () => {
      if (failed || cancelled) {
        return
      }
      const delta = computeMobileLivePtyPayload({ previousSpoken: spoken, nextSpoken: text })
      if (!delta.payload) {
        return
      }
      try {
        if (await sendTerminal(delta.payload)) {
          spoken = delta.spoken
        } else {
          failed = true
        }
      } catch {
        failed = true
      }
    })
    return true
  }
  return {
    snapshot(snapshot: MobileDictationLiveSnapshot): boolean {
      if (cancelled || final || snapshot.live !== true || !Number.isInteger(snapshot.revision)) {
        return false
      }
      if (snapshot.dictationId && snapshot.dictationId !== dictationId) {
        if (retiredIds.has(snapshot.dictationId)) {
          return false
        }
        if (dictationId) {
          retiredIds.add(dictationId)
        }
        dictationId = snapshot.dictationId
        revision = 0
      }
      if (snapshot.revision === undefined || snapshot.revision <= revision) {
        return false
      }
      revision = snapshot.revision
      return apply(resolveMobileLiveSpoken({ ...snapshot, previousSpoken: spoken }))
    },
    cancel(): void {
      cancelled = true
    },
    finish(text: string): Promise<'unused' | 'inserted' | 'failed' | 'cancelled'> {
      final ??= (async () => {
        if (cancelled) {
          return 'cancelled'
        }
        if (failed) {
          return 'failed'
        }
        if (!applied) {
          return 'unused'
        }
        apply(text)
        await chain
        if (cancelled) {
          return 'cancelled'
        }
        // A rewrite with no safe terminal prefix cannot be applied without risking other input.
        return failed || spoken !== text ? 'failed' : 'inserted'
      })()
      return final
    }
  }
}
export type MobileDictationLiveDelivery = ReturnType<typeof createMobileDictationLiveDelivery>
