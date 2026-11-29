import type { TerminalFocusEvidence } from './workspace-layout/terminal-surfaces/terminal-reveal-identity'

export type RuntimeTerminalFocus = TerminalFocusEvidence & {
  handle: string
  tabId: string
  worktreeId: string
  navigated?: boolean
}
