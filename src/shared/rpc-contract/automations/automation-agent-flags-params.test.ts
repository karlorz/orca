import { describe, expect, it } from 'vitest'
import {
  AutomationCanonicalLaunchSetup,
  AutomationCreate,
  AutomationLaunchSetupPatch,
  AutomationUpdateFields
} from './automation-params'
import { assertAutomationExtraAgentArgs } from '../../automations/launch/automation-extra-agent-args-record'

const BASE_CREATE = {
  name: 'Nightly',
  prompt: 'Run checks',
  agentId: 'grok',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1798842000000
}

describe('automation agent flags RPC params', () => {
  it('accepts and preserves agent flags, model, effort, and profile alongside extraAgentArgs', () => {
    const create = AutomationCreate.parse({
      ...BASE_CREATE,
      agentFlags: '--verbose',
      model: 'custom-slug',
      reasoningEffort: 'high',
      agentProfile: 'minimal',
      extraAgentArgs: '--add-dir docs'
    })
    expect(create.agentFlags).toBe('--verbose')
    expect(create.model).toBe('custom-slug')
    expect(create.reasoningEffort).toBe('high')
    expect(create.agentProfile).toBe('minimal')
    expect(create.extraAgentArgs).toBe('--add-dir docs')

    const update = AutomationUpdateFields.parse({
      agentFlags: '--verbose',
      model: 'custom-slug',
      reasoningEffort: 'high',
      agentProfile: 'minimal',
      extraAgentArgs: '--add-dir docs'
    })
    expect(update.agentFlags).toBe('--verbose')
    expect(update.agentProfile).toBe('minimal')
    expect(update.extraAgentArgs).toBe('--add-dir docs')
  })

  it('accepts agent flags and profile on canonical setup, setup patch, and patch copy', () => {
    const setup = AutomationCanonicalLaunchSetup.parse({
      surface: 'terminal',
      agentFlags: '--verbose',
      agentProfile: 'minimal'
    })
    expect(setup.agentFlags).toBe('--verbose')
    expect(setup.agentProfile).toBe('minimal')

    const patch = AutomationLaunchSetupPatch.parse({
      agentFlags: '--add-dir "My Docs"',
      agentProfile: null
    })
    expect(patch.agentFlags).toBe('--add-dir "My Docs"')
    expect(patch.agentProfile).toBeNull()

    const copyPatch = AutomationLaunchSetupPatch.parse({
      copy: { surface: 'terminal', agentFlags: '--verbose', agentProfile: 'minimal' }
    })
    expect(copyPatch.copy?.agentFlags).toBe('--verbose')
  })

  it('rejects dedicated choice override flags at create, update, setup, and patch schemas', () => {
    const badFlags = [
      '--model=x',
      '--permission-mode=y',
      '-c model_reasoning_effort=high',
      '--effort=high',
      '--agent minimal',
      '--add-dir "unclosed'
    ]
    for (const agentFlags of badFlags) {
      expect(AutomationCreate.safeParse({ ...BASE_CREATE, agentFlags }).success).toBe(false)
      expect(AutomationUpdateFields.safeParse({ agentFlags }).success).toBe(false)
      expect(AutomationCanonicalLaunchSetup.safeParse({ agentFlags }).success).toBe(false)
      expect(AutomationLaunchSetupPatch.safeParse({ agentFlags }).success).toBe(false)
    }
  })

  it('keeps keepDueRun on AutomationUpdateFields when combined with agentFlags', () => {
    const parsed = AutomationUpdateFields.parse({ keepDueRun: true, agentFlags: '--verbose' })
    expect(parsed.keepDueRun).toBe(true)
    expect(parsed.agentFlags).toBe('--verbose')
  })

  it('preserves custom ACP bot-only refinement and invalid agent id rejection', () => {
    const customOk = AutomationCreate.safeParse({ ...BASE_CREATE, agentId: 'my-custom-acp', bot: undefined })
    expect(customOk.success).toBe(false)
    if (!customOk.success) {
      expect(customOk.error.issues.some((issue) => issue.message.includes('only supported on bot automations'))).toBe(true)
    }
    const badId = AutomationCreate.safeParse({ ...BASE_CREATE, agentId: 'not a valid id!' })
    expect(badId.success).toBe(false)
    if (!badId.success) {
      expect(badId.error.issues.some((issue) => issue.message.includes('Invalid automation agent'))).toBe(true)
    }
  })

  it('refuses reused sessions with non-blank agent flags and allows fresh sessions with extras', () => {
    expect(() =>
      assertAutomationExtraAgentArgs({
        agentId: 'grok',
        reuseSession: true,
        agentFlags: '--verbose'
      })
    ).toThrow(/fresh session/)
    expect(() =>
      assertAutomationExtraAgentArgs({
        agentId: 'grok',
        reuseSession: false,
        agentFlags: '--verbose',
        extraAgentArgs: '--add-dir docs'
      })
    ).not.toThrow()
  })
})
