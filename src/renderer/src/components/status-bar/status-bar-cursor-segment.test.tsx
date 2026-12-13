import type * as I18nModule from '@/i18n/i18n'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { getUsageWindowSections } from '../../../../shared/agent-usage/display/usage-provider-windows'
import {
  CURSOR_MODELS_BUCKET_NAME,
  CURSOR_OTHER_MODELS_BUCKET_NAME
} from '../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

vi.mock('@/i18n/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof I18nModule>()),
  i18n: { language: 'en' },
  translate: (_key: string, fallback: string, values?: Record<string, string>) => {
    let result = fallback
    for (const [key, value] of Object.entries(values ?? {})) {
      result = result.replace(`{{${key}}}`, value)
    }
    return result
  }
}))

vi.mock('@/components/agent/icons/AgentIcon', () => ({
  AgentIcon: () => null
}))

vi.mock('../../store', () => ({
  useAppStore: (selector: (state: { usagePercentageDisplay: 'used' | 'remaining' }) => unknown) =>
    selector({ usagePercentageDisplay: 'used' })
}))

function windowOf(usedPercent: number): RateLimitWindow {
  return { usedPercent, windowMinutes: 43_200, resetsAt: null, resetDescription: null }
}

function cursorLimits(overrides: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'cursor',
    session: null,
    weekly: null,
    monthly: windowOf(92),
    buckets: [
      { name: CURSOR_MODELS_BUCKET_NAME, ...windowOf(45) },
      { name: CURSOR_OTHER_MODELS_BUCKET_NAME, ...windowOf(50) }
    ],
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    ...overrides
  }
}

describe('Cursor status-bar segment', () => {
  it('renders both plan pools instead of filtering them out as unknown buckets', async () => {
    // Cursor’s whole-meter pools must bypass Gemini’s experimental-model allowlist.
    const { ProviderSegment } = await import('./usage/StatusBarProviderSegment')
    const markup = renderToStaticMarkup(
      <ProviderSegment p={cursorLimits()} compact={false} display="used" mode="verbose" />
    )
    expect(markup).toContain(CURSOR_MODELS_BUCKET_NAME)
    expect(markup).toContain(CURSOR_OTHER_MODELS_BUCKET_NAME)
    expect(markup).toContain('45%')
    expect(markup).toContain('50%')
  })

  it('falls back to the plan total when no bucket is renderable', async () => {
    const { ProviderSegment } = await import('./usage/StatusBarProviderSegment')
    const markup = renderToStaticMarkup(
      <ProviderSegment
        p={cursorLimits({ buckets: [{ name: 'Unknown pool', ...windowOf(70) }] })}
        compact={false}
        display="used"
        mode="verbose"
      />
    )
    expect(markup).not.toContain('Unknown pool')
    expect(markup).toContain('92%')
  })
})

describe('getWindowSections for Cursor', () => {
  it('shows the model pools without duplicating the plan total', () => {
    const sections = getUsageWindowSections(cursorLimits())
    expect(sections.filter(({ window }) => window !== null)).toMatchObject([
      { kind: 'bucket', window: { usedPercent: 45 } },
      { kind: 'bucket', window: { usedPercent: 50 } }
    ])
  })

  it('leaves other providers unchanged when they report no monthly window', async () => {
    const { getWindowSections } = await import('./usage/provider-usage-panel')
    const sections = getWindowSections(cursorLimits({ monthly: null, provider: 'claude' }))
    expect(sections.some((section) => section.label === 'Plan')).toBe(false)
  })
})
