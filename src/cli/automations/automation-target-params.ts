import type {
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../shared/automations/automation-definition'

import type { AutomationDestination } from '../../shared/automations/ownership/automation-owner-precondition'

export type AutomationCreateParams = Omit<AutomationCreateInput, 'projectId' | 'timezone'> & {
  destination?: AutomationDestination
  repo?: string
  timezone?: string
  workspace?: string
}

export type AutomationUpdateParams = AutomationUpdateInput & {
  repo?: string
  workspace?: string
}
