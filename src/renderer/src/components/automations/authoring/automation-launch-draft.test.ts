import { expect, it } from 'vitest'
import type { AutomationDraft } from './AutomationEditorDialog'
import { pickAutomationLaunch } from './automation-launch-draft'
import { applyAutomationLaunchSetupPatch } from '../../../../../shared/automations/launch/automation-launch-setup'

it('keeps displayed dedicated flags in the canonical copy when rebinding agents', () => {
  const current: AutomationDraft = {
    name: 'Check',
    prompt: 'Review',
    agentId: 'grok',
    agentProfile: 'minimal',
    agentFlags: '--verbose',
    launchPreferences: { model: 'grok-4.7' },
    extraAgentArgs: '',
    bot: null,
    projectId: 'repo',
    workspaceMode: 'new_per_run',
    workspaceId: '',
    baseBranch: '',
    reuseSession: false,
    precheckCommand: '',
    precheckTimeoutSeconds: '60',
    preset: 'daily',
    time: '09:00',
    dayOfWeek: '1',
    customSchedule: '',
    savedSchedule: null,
    missedRunGraceMinutes: '720',
    scheduleWarning: null
  }
  const next = pickAutomationLaunch(current, 'claude', undefined, undefined, true, 'terminal')
  expect(next.agentFlags).toBe('--verbose')
  expect(next.agentProfile).toBeNull()
  const persisted = applyAutomationLaunchSetupPatch(
    {
      agentId: next.agentId,
      launchSetupPatch: next.launchSetupPatch
    },
    { agentId: current.agentId, agentFlags: current.agentFlags, agentProfile: current.agentProfile }
  )
  expect(persisted).toMatchObject({
    agentId: 'claude',
    agentFlags: '--verbose',
    agentProfile: null
  })
})
