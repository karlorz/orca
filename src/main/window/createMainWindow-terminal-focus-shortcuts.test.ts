import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings, getDefaultUIState } from '../../shared/orca-profiles/constants'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installMainWindowShortcutRouting } from './main-window/main-window-shortcut-routing'

const { appMock } = vi.hoisted(() => ({ appMock: { isPackaged: true } }))
vi.mock('electron', () => ({ app: appMock }))

function shortcutWindow(keybindings?: KeybindingOverrides) {
  const settings = getDefaultSettings('')
  const voice = settings.voice
  if (!voice) {
    throw new Error('Default voice settings are required by this fixture')
  }
  let terminalFocused = false
  const webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    isDevToolsOpened: vi.fn(() => false),
    openDevTools: vi.fn(),
    closeDevTools: vi.fn()
  })
  const window = Object.assign(new EventEmitter(), { webContents })
  installMainWindowShortcutRouting({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing only subscribes to these emitters and uses the supplied WebContents methods.
    mainWindow: window as unknown as BrowserWindow,
    focus: {
      dispose: () => {},
      isFloatingPanelFocused: () => false,
      isFloatingTerminalInputFocused: () => false,
      isMarkdownEditorFocused: () => false,
      isRendererProcessGone: () => false,
      isShortcutRecorderFocused: () => false,
      isTerminalInputFocused: () => terminalFocused,
      notifySystemResume: () => {}
    },
    nativeSettings: {
      getSettings: () => settings,
      getUI: getDefaultUIState,
      onSettingsChanged: () => () => {},
      onUIChanged: () => () => {},
      requestCoreWrite: async () => {}
    },
    opts: {
      getKeybindings: () => ({
        'worktree.palette': [process.platform === 'darwin' ? 'Mod+J' : 'Mod+Shift+J'],
        'voice.dictation': ['Mod+E'],
        ...keybindings
      })
    }
  })
  function input(overrides: Partial<Electron.Input>) {
    const preventDefault = vi.fn()
    webContents.emit(
      'before-input-event',
      { preventDefault },
      {
        type: 'keyDown',
        code: 'KeyJ',
        key: 'j',
        meta: process.platform === 'darwin',
        control: process.platform !== 'darwin',
        alt: false,
        shift: process.platform !== 'darwin',
        ...overrides
      }
    )
    return preventDefault
  }
  function doubleTapShift() {
    const key = {
      code: 'ShiftLeft',
      key: 'Shift',
      meta: false,
      control: false,
      alt: false,
      shift: true
    }
    input({ ...key, type: 'keyDown' })
    input({ ...key, type: 'keyUp' })
    const prevented = input({ ...key, type: 'keyDown' })
    input({ ...key, type: 'keyUp' })
    return prevented
  }
  return {
    settings,
    voice,
    webContents,
    input,
    doubleTapShift,
    focusTerminal: () => {
      terminalFocused = true
    }
  }
}

describe('native window shortcut routing', () => {
  beforeEach(() => {
    appMock.isPackaged = true
  })

  it('only intercepts the dictation chord when enabled toggle mode can handle it', () => {
    const h = shortcutWindow()
    const chord = { code: 'KeyE', key: 'e', shift: false }
    h.voice.enabled = false
    expect(h.input(chord)).not.toHaveBeenCalled()
    h.voice.enabled = true
    h.voice.sttModel = 'test-model'
    h.voice.dictationMode = 'hold'
    expect(h.input(chord)).not.toHaveBeenCalled()
    h.voice.dictationMode = 'toggle'
    h.voice.dictationHoldToRecord = false
    expect(h.input(chord)).toHaveBeenCalledOnce()
    expect(h.webContents.send).toHaveBeenCalledWith('ui:dictationKeyDown')
    h.webContents.send.mockClear()
    expect(h.input({ ...chord, isAutoRepeat: true })).toHaveBeenCalledOnce()
    expect(h.webContents.send).not.toHaveBeenCalled()
    h.voice.sttModel = ''
    h.voice.useMacSpeech = true
    expect(h.input(chord)).toHaveBeenCalledOnce()
    expect(h.webContents.send).toHaveBeenCalledWith('ui:dictationKeyDown')
  })

  it('only intercepts double-tap dictation when enabled toggle mode can handle it', () => {
    const h = shortcutWindow({ 'voice.dictation': ['DoubleTap+Shift'] })
    h.voice.enabled = false
    expect(h.doubleTapShift()).not.toHaveBeenCalled()
    h.voice.enabled = true
    h.voice.sttModel = 'test-model'
    h.voice.dictationMode = 'hold'
    expect(h.doubleTapShift()).not.toHaveBeenCalled()
    h.voice.dictationMode = 'toggle'
    h.voice.dictationHoldToRecord = false
    expect(h.doubleTapShift()).toHaveBeenCalledOnce()
    expect(h.webContents.send).toHaveBeenCalledWith('ui:dictationKeyDown')
  })

  it('forwards ctrl/cmd+j to the worktree palette even without a logical key', () => {
    const h = shortcutWindow()
    expect(h.input({})).toHaveBeenCalledOnce()
    expect(h.input({ key: '' })).toHaveBeenCalledOnce()
    expect(h.webContents.send).toHaveBeenCalledTimes(2)
    expect(h.webContents.send).toHaveBeenNthCalledWith(1, 'ui:toggleWorktreePalette')
    expect(h.webContents.send).toHaveBeenNthCalledWith(2, 'ui:toggleWorktreePalette')
  })

  it('suppresses auto-repeat quick-command menu toggles', () => {
    const h = shortcutWindow({ 'tab.openQuickCommandsMenu': ['Mod+Shift+Q'] })
    const chord = { code: 'KeyQ', key: 'q', shift: true }
    expect(h.input(chord)).toHaveBeenCalledOnce()
    expect(h.webContents.send).toHaveBeenCalledWith('ui:toggleQuickCommandsMenu')
    h.webContents.send.mockClear()
    expect(h.input({ ...chord, isAutoRepeat: true })).toHaveBeenCalledOnce()
    expect(h.webContents.send).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'leaves workspace deletion and repeat=%s to the renderer',
    (isAutoRepeat) => {
      const h = shortcutWindow()
      expect(
        h.input({ code: 'Backspace', key: 'Backspace', shift: true, isAutoRepeat })
      ).not.toHaveBeenCalled()
      expect(h.webContents.send).not.toHaveBeenCalled()
    }
  )

  it('lets Terminal-first pass risky app shortcuts through', () => {
    const h = shortcutWindow()
    h.settings.terminalShortcutPolicy = 'terminal-first'
    h.focusTerminal()
    expect(h.input({})).not.toHaveBeenCalled()
    expect(h.webContents.send).not.toHaveBeenCalled()
  })

  it('allows double-tap shortcuts under Terminal-first', () => {
    const h = shortcutWindow({ 'worktree.quickOpen': ['DoubleTap+Shift'] })
    h.settings.terminalShortcutPolicy = 'terminal-first'
    h.focusTerminal()
    expect(h.doubleTapShift()).toHaveBeenCalledOnce()
    expect(h.webContents.send).toHaveBeenCalledExactlyOnceWith('ui:toggleQuickOpen')
  })

  it.each([false, true])(
    'notifies before Orca-first captures a terminal shortcut, double tap=%s',
    (doubleTap) => {
      const h = shortcutWindow(
        doubleTap ? { 'worktree.quickOpen': ['DoubleTap+Shift'] } : undefined
      )
      h.settings.terminalShortcutPolicy = 'orca-first'
      h.focusTerminal()
      expect(doubleTap ? h.doubleTapShift() : h.input({})).toHaveBeenCalledOnce()
      expect(h.webContents.send).toHaveBeenNthCalledWith(1, 'ui:terminalShortcutCaptured', {
        actionId: doubleTap ? 'worktree.quickOpen' : 'worktree.palette'
      })
      expect(h.webContents.send).toHaveBeenNthCalledWith(
        2,
        doubleTap ? 'ui:toggleQuickOpen' : 'ui:toggleWorktreePalette'
      )
    }
  )

  it('leaves the workspace delete chord to the renderer while terminal input is focused', () => {
    const h = shortcutWindow()
    h.settings.terminalShortcutPolicy = 'terminal-first'
    h.focusTerminal()
    expect(h.input({ code: 'Backspace', key: 'Backspace', shift: true })).not.toHaveBeenCalled()
    expect(h.webContents.send).not.toHaveBeenCalled()
  })

  it('toggles devtools on F12 in development', () => {
    appMock.isPackaged = false
    const h = shortcutWindow()
    expect(
      h.input({ code: 'F12', key: 'F12', meta: false, control: false, alt: false })
    ).toHaveBeenCalledOnce()
    expect(h.webContents.openDevTools).toHaveBeenCalledExactlyOnceWith({ mode: 'undocked' })
    expect(h.webContents.closeDevTools).not.toHaveBeenCalled()
  })
})
