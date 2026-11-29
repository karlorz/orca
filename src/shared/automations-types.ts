export * from './automations/automation-definition'
export * from './automations/history/automation-run'
export * from './automations/external/external-automation'
import type { Automation } from './automations/automation-definition'
import type { AutomationRun } from './automations/history/automation-run'
export type AutomationDispatchRequest = {
  automation: Automation
  run: AutomationRun
  dispatchToken: string
}
