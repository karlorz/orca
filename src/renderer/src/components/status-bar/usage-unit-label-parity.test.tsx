import type * as I18nModule from '@/i18n/i18n'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderSegment } from './usage/StatusBarProviderSegment'
import { UsageUnitLabel, usageChipShowsPercentage } from './usage/usage-unit-label'

vi.mock('@/i18n/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof I18nModule>()),
  translate: (_key: string, fallback: string, values: Record<string, string> = {}) =>
    Object.entries(values).reduce(
      (text, [key, value]) => text.replace(`{{${key}}}`, value),
      fallback
    )
}))
vi.mock('@/components/agent/icons/AgentIcon', () => ({
  AgentIcon: () => null,
  getAgentCatalog: () => []
}))
vi.mock('@/components/status-bar/usage/useResetCountdownClock', () => ({
  useResetCountdownClock: () => 0
}))
vi.mock('@/components/ui/dropdown-menu', () => ({ DropdownMenuItem: () => null }))
vi.mock('@/components/settings/form-controls/SettingsFormControls', () => ({
  SettingsSegmentedControl: () => null
}))

function windowOf(usedPercent: number, windowMinutes = 300): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: null, resetDescription: null }
}

function limits(
  provider: ProviderRateLimits['provider'],
  status: ProviderRateLimits['status'],
  rest: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: 0, error: null, status, ...rest }
}

const fixtures: [string, ProviderRateLimits | null][] = [
  ['missing', null],
  ['idle', limits('claude', 'idle', { session: windowOf(5) })],
  ['fetching without data', limits('claude', 'fetching')],
  ['fetching with data', limits('claude', 'fetching', { session: windowOf(5) })],
  ['unavailable', limits('codex', 'unavailable')],
  ['error without data', limits('codex', 'error')],
  ['error with stale data', limits('codex', 'error', { weekly: windowOf(40, 10_080) })],
  ['monthly only', limits('grok', 'ok', { monthly: windowOf(25, 43_200) })],
  ['fable only', limits('claude', 'ok', { fableWeekly: windowOf(30, 10_080) })],
  [
    'capped with extra usage',
    limits('codex', 'ok', {
      session: windowOf(100),
      extraUsage: {
        unit: 'credits',
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unlimited: false,
        balance: 12
      }
    })
  ]
]

describe('usageChipShowsPercentage parity with ProviderSegment', () => {
  for (const mode of ['verbose', 'compact'] as const) {
    for (const compact of [false, true]) {
      it.each(fixtures)(`%s (mode=${mode}, compact=${compact})`, (_name, p) => {
        // The MiniBar's inline width style contains "%" and isn't a rendered percentage.
        const markup = renderToStaticMarkup(
          <ProviderSegment p={p} compact={compact} display="used" mode={mode} />
        ).replace(/style="[^"]*"/g, '')
        expect(usageChipShowsPercentage(p, mode)).toBe(markup.includes('%'))
      })
    }
  }
})

describe('UsageUnitLabel', () => {
  it('names the chosen display in standard and compact modes', () => {
    expect(renderToStaticMarkup(<UsageUnitLabel display="used" />)).toContain('>Used<')
    const compact = renderToStaticMarkup(<UsageUnitLabel compact display="remaining" />)
    expect(compact).toContain('Remaining')
    expect(compact).toContain('aria-hidden="true"')
  })
})
