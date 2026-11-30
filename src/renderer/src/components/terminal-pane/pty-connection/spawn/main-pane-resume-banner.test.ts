// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { TerminalPaneResumeOutcome } from '@/store/terminals/terminal-state'
import {
  admitTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '../../provider-notices/terminal-notice-lifetime'
import {
  acceptMainPaneResumeStart,
  attachResumeCheck,
  showMainPaneResumeOutcome
} from './main-pane-resume-banner'

const state = vi.hoisted(() => {
  const terminalPaneResumeOutcomesByPaneKey: Record<string, TerminalPaneResumeOutcome> = {}
  return { terminalPaneResumeOutcomesByPaneKey }
})
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
vi.mock('./main-starts-pane', () => ({ mainStartsPane: () => true }))
afterEach(() => {
  state.terminalPaneResumeOutcomesByPaneKey = {}
  sessionStorage.clear()
})

it('shows main’s declined outcome once without claiming that attach restored the agent', () => {
  const shown = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the banner owner uses only the captured pane key and its notification callback.
  const session = {
    cacheKey: 'pane',
    showSessionRestoredBanner: shown
  } as unknown as ConnectPanePtySession
  const restored = attachResumeCheck(session, null)
  const lifetime = admitTerminalNoticeLifetime('declined-pty', { fresh: true })
  try {
    state.terminalPaneResumeOutcomesByPaneKey.pane = {
      ptyId: 'declined-pty',
      ptyGeneration: 1,
      outcome: 'resume-unavailable'
    }
    acceptMainPaneResumeStart(session, 'declined-pty')
    expect(restored('declined-pty')).toBe(false)
    showMainPaneResumeOutcome(session, 'other-pty')
    expect(shown).not.toHaveBeenCalled()
    showMainPaneResumeOutcome(session, 'declined-pty')
    showMainPaneResumeOutcome(session, 'declined-pty')
    expect(shown).toHaveBeenCalledExactlyOnceWith('resume-unavailable')
  } finally {
    retireTerminalNoticeLifetime(lifetime)
  }
})
