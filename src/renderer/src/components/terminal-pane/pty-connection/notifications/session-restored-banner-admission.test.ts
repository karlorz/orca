import { expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindSessionRestoredBannerAdmission } from './session-restored-banner-admission'

it('allows a declined resume to replace restored wording and never turns it back into success', () => {
  const shown = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: banner admission only needs pane ID and the notification callback.
  const session = {
    pane: { id: 1 },
    deps: { onShowSessionRestoredBanner: shown }
  } as unknown as ConnectPanePtySession
  bindSessionRestoredBannerAdmission(session)
  session.showSessionRestoredBanner('restored')
  session.showSessionRestoredBanner('restored')
  session.showSessionRestoredBanner('resume-unavailable')
  session.showSessionRestoredBanner('restored')
  session.showSessionRestoredBanner('resume-unavailable')
  expect(shown.mock.calls).toEqual([
    [1, 'restored'],
    [1, 'resume-unavailable']
  ])
})
