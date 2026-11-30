import {
  createDictationTerminalReplacer,
  type DictationInsertionTarget
} from './dictation-insertion-target'
import type { DictationLiveInserter } from './dictation-live-insertion'

export function createTerminalLiveInserter(
  target: Extract<DictationInsertionTarget, { kind: 'terminal' }>
): DictationLiveInserter {
  const replace = createDictationTerminalReplacer(target)
  let activeSegment = ''
  let failed = false
  let queue = Promise.resolve(true)
  const enqueue = (text: string, final: boolean): Promise<boolean> => {
    queue = queue
      .then(async () => {
        if (!replace || failed) {
          return false
        }
        if (text === '' && activeSegment !== '' && !final) {
          return true
        }
        const landed = text === activeSegment || (await replace(activeSegment, text))
        if (!landed) {
          failed = true
          return false
        }
        activeSegment = final ? '' : text
        return true
      })
      .catch(() => {
        failed = true
        return false
      })
    return queue
  }
  return {
    hasTarget: replace !== null,
    // A partial is queued; only freezeSegment acknowledges delivery to the caller.
    applyPartial: (text) => {
      if (!replace || failed) {
        return false
      }
      void enqueue(text, false)
      return true
    },
    freezeSegment: (text) => enqueue(text, true)
  }
}
