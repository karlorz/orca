import { describe, expect, it } from 'vitest'
import { buildAutomationEditDraft } from './authoring/automation-edit-draft'
import { makeAutomation } from './automations-page-fixtures'

describe('automation edit draft launch normalization', () => {
  it('cleans legacy profile and unsupported effort values when opening an edit draft', () => {
    const draft = buildAutomationEditDraft(
      makeAutomation({
        agentId: 'claude',
        model: 'haiku',
        reasoningEffort: 'medium',
        agentProfile: 'minimal'
      })
    )
    expect(draft.agentProfile).toBeUndefined()
    expect(draft.reasoningEffort).toBe('')
    expect(
      buildAutomationEditDraft(
        makeAutomation({ agentId: 'grok', model: 'grok-4.7', reasoningEffort: 'max' })
      ).reasoningEffort
    ).toBe('')
    expect(
      buildAutomationEditDraft(
        makeAutomation({ agentId: 'grok', model: 'grok-4.7', reasoningEffort: 'xhigh' })
      ).reasoningEffort
    ).toBe('xhigh')
  })
})
