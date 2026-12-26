import { expect, it } from 'vitest'
import { terminalFreshAutoClose, workspaceChatFreshAutoClose } from './fresh-surface-auto-close'

it('arms only positively fresh workspace chats', () => {
  expect(
    workspaceChatFreshAutoClose({ reused: false, recovered: false, sessionId: 'chat-1' })
  ).toEqual({ authority: 'workspace-fresh-launch', sessionId: 'chat-1' })
  expect(
    workspaceChatFreshAutoClose({ reused: true, recovered: false, sessionId: 'chat-1' })
  ).toBeUndefined()
  expect(
    workspaceChatFreshAutoClose({ reused: false, recovered: true, sessionId: 'chat-1' })
  ).toBeUndefined()
  expect(
    workspaceChatFreshAutoClose({ reused: false, recovered: false, sessionId: null })
  ).toBeUndefined()
})

it('does not infer Home, selected, reused, recovered, or thread-linked destinations', () => {
  expect(
    workspaceChatFreshAutoClose({ reused: true, recovered: false, sessionId: 'home' })
  ).toBeUndefined()
  expect(
    workspaceChatFreshAutoClose({ reused: false, recovered: true, sessionId: 'selected' })
  ).toBeUndefined()
  expect(
    workspaceChatFreshAutoClose({ reused: false, recovered: false, sessionId: null })
  ).toBeUndefined()
  expect(
    workspaceChatFreshAutoClose({ reused: false, recovered: true, sessionId: 'thread-linked' })
  ).toBeUndefined()
})

it('arms only fresh terminal panes with a PTY', () => {
  expect(
    terminalFreshAutoClose({
      reused: false,
      paneKey: 'tab:pane',
      ptyId: 'pty',
      incarnationId: 'inc-1'
    })
  ).toEqual({
    authority: 'terminal-fresh-launch',
    paneKey: 'tab:pane',
    ptyId: 'pty',
    incarnationId: 'inc-1'
  })
  expect(
    terminalFreshAutoClose({
      reused: true,
      paneKey: 'tab:pane',
      ptyId: 'pty',
      incarnationId: 'inc-1'
    })
  ).toBeUndefined()
  expect(
    terminalFreshAutoClose({ reused: false, paneKey: 'tab:pane', ptyId: null, incarnationId: null })
  ).toBeUndefined()
})
