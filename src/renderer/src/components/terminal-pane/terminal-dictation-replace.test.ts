import { describe, expect, it, vi } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from './pty-transport/pty-transport-types'
import {
  createTerminalDictationReplacer,
  handleDictationReplaceTextEvent
} from './terminal-dictation-replace'

vi.mock('./input/paste/terminal-programmatic-text-paste', () => ({
  handleTerminalProgrammaticTextPaste: vi.fn(async ({ detail }: { detail: { text?: string } }) => {
    // Why: production paste is async (plan, chunked writes, PTY backpressure).
    // A sync mock hid later backspaces overtaking an insert still in flight.
    await Promise.resolve()
    writes.push(`insert:${detail.text ?? ''}`)
    return true
  })
}))

vi.mock('./input/paste/terminal-pty-paste-writer', () => ({
  writeTerminalPastePtyInput: vi.fn(async (_transport: unknown, data: string) => {
    writes.push(`backspace:${data.length}`)
    await Promise.resolve()
    return true
  })
}))

const writes: string[] = []

describe('handleDictationReplaceTextEvent', () => {
  it('does not insert a replacement after backspaces are refused', async () => {
    writes.length = 0
    const transport = { getPtyId: () => 'pty-1', isConnected: () => true }
    const pane = { id: 1, leafId: 'leaf-1', terminal: {} }
    vi.mocked(
      (await import('./input/paste/terminal-pty-paste-writer')).writeTerminalPastePtyInput
    ).mockResolvedValueOnce(false)
    const result = await handleDictationReplaceTextEvent({
      tabId: 'tab-1',
      detail: { tabId: 'tab-1', paneId: 1, backspaces: 2, text: 'new' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only pane identity and terminal buffer.
      getManager: () => ({ getPanes: () => [pane] }) as unknown as PaneManager,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer is mocked; target guards use the real transport identity methods.
      getPaneTransports: () => new Map([[1, transport]]) as unknown as Map<number, PtyTransport>
    })
    expect(result).toBe(false)
    expect(writes).toEqual([])
  })

  it('keeps the stream bound to its original PTY across partials', async () => {
    writes.length = 0
    let ptyId = 'original'
    const transport = { getPtyId: () => ptyId, isConnected: () => true }
    const pane = { id: 1, leafId: 'leaf-1', terminal: {} }
    const replace = createTerminalDictationReplacer({
      tabId: 'tab-1',
      paneId: 1,
      focusAfterPaste: () => false,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only pane identity and terminal buffer.
      getManager: () => ({ getPanes: () => [pane] }) as unknown as PaneManager,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer is mocked; target guards use the real transport identity methods.
      getPaneTransports: () => new Map([[1, transport]]) as unknown as Map<number, PtyTransport>
    })
    expect(await replace?.('', 'hello')).toBe(true)
    ptyId = 'replacement'
    expect(await replace?.('hello', 'new')).toBe(false)
    expect(writes).toEqual(['insert:hello'])
  })
  it('serializes overlapping live-insert replaces so a long wrapped line cannot be wiped by a later short partial', async () => {
    writes.length = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mocked paste writers use only these transport identity and input methods.
    const transport = {
      getPtyId: () => 'pty-1',
      isConnected: () => true,
      sendInput: vi.fn(),
      sendInputAccepted: vi.fn()
    } as unknown as PtyTransport
    const pane = {
      id: 1,
      leafId: 'leaf-1',
      terminal: { modes: {}, focus: vi.fn() }
    }
    const args = {
      tabId: 'tab-1',
      getManager: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dictation reads only these pane lookup methods; pane terminals supply the inspected buffer fields.
        ({
          getPanes: () => [pane],
          getActivePane: () => pane
        }) as unknown as PaneManager,
      getPaneTransports: () => new Map([[1, transport]])
    }

    const first = handleDictationReplaceTextEvent({
      ...args,
      detail: { tabId: 'tab-1', paneId: 1, backspaces: 3, text: '一二三四五六七八九十' }
    })
    const second = handleDictationReplaceTextEvent({
      ...args,
      detail: { tabId: 'tab-1', paneId: 1, backspaces: 10, text: '短' }
    })

    await Promise.all([first, second])

    expect(writes).toEqual([
      'backspace:3',
      'insert:一二三四五六七八九十',
      'backspace:10',
      'insert:短'
    ])
  })

  it('caps backspaces against mock buffer on active pane so prefix is preserved on keepLength-0 wrap', async () => {
    writes.length = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mocked paste writers use only these transport identity and input methods.
    const transport = {
      getPtyId: () => 'pty-1',
      isConnected: () => true,
      sendInput: vi.fn(),
      sendInputAccepted: vi.fn()
    } as unknown as PtyTransport
    // Buffer has row 0 "prefix prompt " (isWrapped=false)
    // and row 1 "尾巴" (isWrapped=false, hard wrap), cursor at x=2, y=1
    const buffer = {
      cursorX: 2,
      cursorY: 1,
      getLine: (y: number) => {
        if (y === 0) {
          return {
            isWrapped: false,
            translateToString: () => 'prefix prompt '
          }
        }
        if (y === 1) {
          return {
            isWrapped: false,
            translateToString: () => '尾巴'
          }
        }
        return undefined
      }
    }
    const pane = {
      id: 1,
      leafId: 'leaf-1',
      terminal: { modes: {}, focus: vi.fn(), buffer: { active: buffer } }
    }
    const args = {
      tabId: 'tab-1',
      getManager: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dictation reads only these pane lookup methods; pane terminals supply the inspected buffer fields.
        ({
          getPanes: () => [pane],
          getActivePane: () => pane
        }) as unknown as PaneManager,
      getPaneTransports: () => new Map([[1, transport]])
    }

    // Detail requested 4 backspaces for liveSegment '前綴尾巴' (4 graphemes), but only 2 ('尾巴') are on current unwrapped line
    await handleDictationReplaceTextEvent({
      ...args,
      detail: {
        tabId: 'tab-1',
        paneId: 1,
        backspaces: 4,
        liveSegment: '前綴尾巴',
        text: '新詞'
      }
    })

    // Backspaces must be capped at 2, not wiping prefix on row 0
    expect(writes).toEqual(['backspace:2', 'insert:新詞'])
  })
})
