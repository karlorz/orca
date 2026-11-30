import { automationCanonicalLaunchSetup } from '../../../../../shared/automations/launch/automation-canonical-launch-setup'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationSaveContext } from './automation-save-context'
type Draft = AutomationSaveContext['local']['draft']
export function automationForkLaunchInput(
  draft: Draft,
  currentAutomation: Automation | null,
  edited: (key: keyof Draft) => boolean
) {
  const currentSetup = currentAutomation ? automationCanonicalLaunchSetup(currentAutomation) : null
  return {
    agentProfile:
      draft.agentId === 'grok'
        ? edited('agentProfile')
          ? (draft.agentProfile ?? null)
          : (currentSetup?.agentProfile ?? null)
        : null,
    agentFlags: edited('agentFlags')
      ? draft.agentFlags?.trim() || null
      : (currentSetup?.agentFlags ?? null)
  }
}
