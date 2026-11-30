import { describe, expect, it, vi } from 'vitest'
import { createMobileDictationLiveDelivery } from './mobile-dictation-live-delivery'

describe('captured mobile live dictation delivery', () => {
  it('replaces the same captured chat and consumes its final once', async () => {
    let draft = ''
    const live = createMobileDictationLiveDelivery({
      replaceChat: (text) => {
        draft = text
        return true
      }
    })
    expect(live.snapshot({ live: true, revision: 1, partialText: 'hello' })).toBe(true)
    live.snapshot({ live: true, revision: 2, partialText: 'hello world' })
    expect(await live.finish('hello world.')).toBe('inserted')
    expect(draft).toBe('hello world.')
  })
  it('serializes acknowledged terminal deltas and ignores old revisions', async () => {
    const sent: string[] = []
    const live = createMobileDictationLiveDelivery({
      sendTerminal: async (bytes) => {
        sent.push(bytes)
        return true
      }
    })
    live.snapshot({ live: true, revision: 2, partialText: 'hello' })
    expect(live.snapshot({ live: true, revision: 1, partialText: 'old' })).toBe(false)
    live.snapshot({ live: true, revision: 3, partialText: 'hello world' })
    expect(await live.finish('hello world.')).toBe('inserted')
    expect(sent).toEqual(['hello', ' world', '.'])
  })
  it('does not replay a whole final after a failed or ambiguous terminal send', async () => {
    const sendTerminal = vi.fn(async () => false)
    const live = createMobileDictationLiveDelivery({ sendTerminal })
    live.snapshot({ live: true, revision: 1, partialText: 'hello' })
    expect(await live.finish('hello world')).toBe('failed')
    expect(sendTerminal).toHaveBeenCalledOnce()
  })
  it('leaves final-only insertion available when no live destination accepted text', async () => {
    const live = createMobileDictationLiveDelivery({})
    expect(live.snapshot({ live: true, revision: 1, partialText: 'hello' })).toBe(false)
    expect(await live.finish('hello')).toBe('unused')
  })
  it('drops queued writes on cancel while an acknowledged write is still in flight', async () => {
    let acknowledge: ((value: boolean) => void) | undefined
    const sendTerminal = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          acknowledge = resolve
        })
    )
    const live = createMobileDictationLiveDelivery({ sendTerminal })
    live.snapshot({ live: true, revision: 1, partialText: 'hello' })
    live.snapshot({ live: true, revision: 2, partialText: 'hello world' })
    await Promise.resolve()
    live.cancel()
    acknowledge?.(true)
    expect(await live.finish('hello world.')).toBe('cancelled')
    await Promise.resolve()
    expect(sendTerminal).toHaveBeenCalledOnce()
    expect(live.snapshot({ live: true, revision: 3, partialText: 'late' })).toBe(false)
  })
  it('reports an unsafe final rewrite instead of claiming it was inserted', async () => {
    const sendTerminal = vi.fn(async () => true)
    const live = createMobileDictationLiveDelivery({ sendTerminal })
    live.snapshot({ live: true, revision: 1, partialText: 'hello' })
    expect(await live.finish('world')).toBe('failed')
    expect(sendTerminal.mock.calls).toHaveLength(1)
  })
  it('consumes the final once and rejects snapshots from a retired retry', async () => {
    const replaceChat = vi.fn(() => true)
    const live = createMobileDictationLiveDelivery({ replaceChat })
    live.snapshot({ live: true, dictationId: 'first', revision: 3, partialText: 'hello' })
    live.snapshot({ live: true, dictationId: 'retry', revision: 1, partialText: 'hello world' })
    expect(
      live.snapshot({ live: true, dictationId: 'first', revision: 4, partialText: 'late' })
    ).toBe(false)
    expect(await live.finish('hello world.')).toBe('inserted')
    expect(await live.finish('duplicate')).toBe('inserted')
    expect(replaceChat.mock.calls).toHaveLength(3)
  })
  it('keeps a rejected chat edit out of the final-only fallback', async () => {
    const live = createMobileDictationLiveDelivery({ replaceChat: () => false })
    expect(live.snapshot({ live: true, revision: 1, partialText: 'hello' })).toBe(false)
    expect(await live.finish('hello')).toBe('failed')
  })
})
