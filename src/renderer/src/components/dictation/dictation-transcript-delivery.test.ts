// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { registerDictationTerminalTarget } from './dictation-insertion-target'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'

vi.mock('sonner', () => ({ toast: { message: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function clipboard() {
  const write = vi.fn(async (_text: string) => {})
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { writeClipboardText: write } }
  })
  return write
}

it('waits for terminal acceptance before reporting final text as landed', async () => {
  const copied = clipboard()
  const pane = document.createElement('div')
  document.body.append(pane)
  const accepted = Promise.withResolvers<boolean>()
  const unregister = registerDictationTerminalTarget('tab', {
    insert: async () => true,
    pressEnter: async () => {},
    replace: () => () => accepted.promise
  })
  try {
    const target = { kind: 'terminal' as const, tabId: 'tab', paneId: 1, pane }
    const delivery = createDictationTranscriptDelivery(false, target)
    delivery('final words', target)
    await Promise.resolve()
    expect(delivery.landedText()).toBe('')
    accepted.resolve(true)
    expect(await delivery.settled()).toBe(true)
    expect(delivery.landedText()).toBe('final words')
    expect(copied).not.toHaveBeenCalled()
  } finally {
    unregister()
  }
})

it('copies refused terminal finals and never reports them as landed', async () => {
  const copied = clipboard()
  const pane = document.createElement('div')
  document.body.append(pane)
  const unregister = registerDictationTerminalTarget('tab', {
    insert: async () => true,
    pressEnter: async () => {},
    replace: () => async () => false
  })
  try {
    const target = { kind: 'terminal' as const, tabId: 'tab', paneId: 1, pane }
    const delivery = createDictationTranscriptDelivery(false, target)
    delivery.partial('partial')
    delivery('first final', target)
    delivery('second final', target)
    expect(await delivery.settled()).toBe(false)
    expect(delivery.landedText()).toBe('')
    expect(copied.mock.calls.map(([text]) => text)).toEqual([
      'first final',
      'first final second final'
    ])
  } finally {
    unregister()
  }
})

it('copies the final after the user edits the live text instead of appending to their edit', async () => {
  const copied = clipboard()
  const element = document.createElement('textarea')
  document.body.append(element)
  const target = { kind: 'text' as const, element }
  const delivery = createDictationTranscriptDelivery(false, target)
  expect(delivery.partial('hello')).toBe(true)
  element.value = 'my edit'
  expect(delivery.partial('hello world')).toBe(false)
  delivery('hello world again', target)
  expect(await delivery.settled()).toBe(false)
  expect(element.value).toBe('my edit')
  expect(copied).toHaveBeenCalledExactlyOnceWith('hello world again')
})
