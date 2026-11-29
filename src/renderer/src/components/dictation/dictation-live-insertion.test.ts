// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerDictationTerminalTarget } from './dictation-insertion-target'
import { createDictationLiveInserter } from './dictation-live-insertion'

describe('createDictationLiveInserter', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  it('streams replace-in-place into a textarea from the first partial', () => {
    const element = document.createElement('textarea')
    element.value = 'prefix '
    element.selectionStart = element.selectionEnd = element.value.length
    document.body.append(element)
    const inserter = createDictationLiveInserter({ kind: 'text', element })

    expect(inserter.applyPartial('我想')).toBe(true)
    expect(element.value).toBe('prefix 我想')
    expect(inserter.applyPartial('我想食飯')).toBe(true)
    expect(element.value).toBe('prefix 我想食飯')
  })

  it('rewrites the active segment when Apple revises the partial', () => {
    const element = document.createElement('textarea')
    document.body.append(element)
    const inserter = createDictationLiveInserter({ kind: 'text', element })

    inserter.applyPartial('我想食反')
    expect(element.value).toBe('我想食反')
    inserter.applyPartial('我想食飯')
    expect(element.value).toBe('我想食飯')
  })

  it('ignores an empty partial so a wrap or Apple gap cannot wipe the live segment', () => {
    const element = document.createElement('textarea')
    document.body.append(element)
    const inserter = createDictationLiveInserter({ kind: 'text', element })

    inserter.applyPartial('今日天氣好好好所以我想講多幾句')
    expect(inserter.applyPartial('')).toBe(true)
    expect(element.value).toBe('今日天氣好好好所以我想講多幾句')
  })

  it('freezes a pause segment and starts the next one after it', () => {
    const element = document.createElement('textarea')
    document.body.append(element)
    const inserter = createDictationLiveInserter({ kind: 'text', element })

    inserter.applyPartial('今日')
    inserter.freezeSegment('今日天氣好')
    inserter.applyPartial('唔錯')
    expect(element.value).toBe('今日天氣好唔錯')
  })

  it('freezes when the user edits the live segment', () => {
    const element = document.createElement('textarea')
    document.body.append(element)
    const inserter = createDictationLiveInserter({ kind: 'text', element })
    inserter.applyPartial('hello')
    element.value = 'hexxo'
    expect(inserter.applyPartial('hello world')).toBe(false)
    expect(inserter.freezeSegment('hello world again')).toBe(false)
    expect(element.value).toBe('hexxo')
  })

  it('is disabled when no insertion target was captured', () => {
    const inserter = createDictationLiveInserter(null)
    expect(inserter.hasTarget).toBe(false)
    expect(inserter.applyPartial('hello')).toBe(false)
  })

  it('waits for terminal writes and stops advancing after a refused partial', async () => {
    const pane = document.createElement('div')
    document.body.append(pane)
    const replace = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const unregister = registerDictationTerminalTarget('tab-1', {
      insert: async () => true,
      pressEnter: async () => {},
      replace: () => replace
    })
    try {
      const inserter = createDictationLiveInserter({
        kind: 'terminal',
        tabId: 'tab-1',
        paneId: 2,
        pane
      })
      expect(inserter.applyPartial('hello')).toBe(true)
      expect(inserter.applyPartial('hello world')).toBe(true)
      expect(await inserter.freezeSegment('final words')).toBe(false)
      expect(replace.mock.calls).toEqual([
        ['', 'hello'],
        ['hello', 'hello world']
      ])
      expect(inserter.applyPartial('later')).toBe(false)
    } finally {
      unregister()
    }
  })

  it('refuses a final after the captured terminal registration is replaced', async () => {
    const pane = document.createElement('div')
    document.body.append(pane)
    const input = {
      insert: async () => true,
      pressEnter: async () => {},
      replace: () => vi.fn(async () => true)
    }
    const unregister = registerDictationTerminalTarget('tab-1', input)
    const inserter = createDictationLiveInserter({
      kind: 'terminal',
      tabId: 'tab-1',
      paneId: 2,
      pane
    })
    const unregisterNext = registerDictationTerminalTarget('tab-1', { ...input })
    try {
      expect(await inserter.freezeSegment('hello')).toBe(false)
    } finally {
      unregister()
      unregisterNext()
    }
  })
})
