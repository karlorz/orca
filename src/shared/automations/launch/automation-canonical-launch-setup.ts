import type { AutomationLaunchSetup } from './automation-launch-types'
import {
  normalizeAutomationModel,
  normalizeAutomationReasoningEffort,
  isAutomationReasoningEffortSupported,
  type AutomationLaunchFields
} from '../../automation-model'
import type { BotAgent } from '../../bot-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'

export function automationCanonicalLaunchSetup(
  automation: AutomationLaunchSetup &
    AutomationLaunchFields & { agentId?: TuiAgent | BotAgent; launchSetup?: AutomationLaunchSetup }
): AutomationLaunchSetup {
  if (automation.launchSetup) {
    return { ...automation.launchSetup }
  }
  const model = normalizeAutomationModel(automation.model)
  const effort =
    automation.agentId &&
    isTuiAgent(automation.agentId) &&
    isAutomationReasoningEffortSupported(automation.agentId, model, automation.reasoningEffort)
      ? normalizeAutomationReasoningEffort(automation.reasoningEffort)
      : undefined
  const legacyPreferences = model
    ? { model, ...(effort ? { options: { effort } } : {}) }
    : undefined
  return {
    ...(automation.surface !== undefined ? { surface: automation.surface } : {}),
    ...(automation.extraAgentArgs !== undefined
      ? { extraAgentArgs: automation.extraAgentArgs }
      : {}),
    ...(automation.launchPreferences !== undefined || legacyPreferences
      ? { launchPreferences: automation.launchPreferences ?? legacyPreferences }
      : {}),
    ...(automation.agentArgs !== undefined ? { agentArgs: automation.agentArgs } : {}),
    ...(automation.agentProfile !== undefined ? { agentProfile: automation.agentProfile } : {}),
    ...(automation.agentFlags !== undefined ? { agentFlags: automation.agentFlags } : {})
  }
}
