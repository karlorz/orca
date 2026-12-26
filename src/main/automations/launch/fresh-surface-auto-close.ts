/** Produced only by a positively fresh accepted creation, never by reuse or recovery. */
export type FreshSurfaceAutoClose =
  | { authority: 'bot-new-conversation'; sessionId: string }
  | { authority: 'workspace-fresh-launch'; sessionId: string }
  | {
      authority: 'terminal-fresh-launch'
      paneKey: string
      ptyId: string
      incarnationId: string | null
    }

export function workspaceChatFreshAutoClose(input: {
  reused: boolean
  recovered: boolean
  sessionId: string | null
}): Extract<FreshSurfaceAutoClose, { authority: 'workspace-fresh-launch' }> | undefined {
  if (input.reused || input.recovered || !input.sessionId) {
    return undefined
  }
  return { authority: 'workspace-fresh-launch', sessionId: input.sessionId }
}

export function terminalFreshAutoClose(input: {
  reused: boolean
  paneKey: string | null
  ptyId: string | null
  incarnationId: string | null
}): Extract<FreshSurfaceAutoClose, { authority: 'terminal-fresh-launch' }> | undefined {
  if (input.reused || !input.paneKey || !input.ptyId) {
    return undefined
  }
  return {
    authority: 'terminal-fresh-launch',
    paneKey: input.paneKey,
    ptyId: input.ptyId,
    incarnationId: input.incarnationId
  }
}
