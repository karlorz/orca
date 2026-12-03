import type { ActivityMarkPatch } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { JiraQuickFilterState } from '../../../shared/jira/jira-quick-filters'
import type {
  JiraSavedFilterState,
  JiraSavedFilterMutation
} from '../../../shared/jira/jira-saved-filters'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { FeatureInteractionId } from '../../../shared/feature-education/interactions/feature-interaction-catalog'

export type UiPersistedStateApi = {
  getJiraQuickFilters?: () => Promise<JiraQuickFilterState>
  setJiraQuickFilters?: (state: JiraQuickFilterState) => Promise<JiraQuickFilterState>
  getJiraSavedFilters?: () => Promise<JiraSavedFilterState>
  mutateJiraSavedFilters?: (mutation: JiraSavedFilterMutation) => Promise<JiraSavedFilterState>
  get: () => Promise<PersistedUIState>
  set: (args: Partial<PersistedUIState>) => Promise<void>
  /** Unlike web set, rejects transport failures so the diff writer retries unacknowledged patches. */
  setWithAck?: (args: Partial<PersistedUIState>) => Promise<void>
  recordFeatureInteraction: (id: FeatureInteractionId) => Promise<PersistedUIState>
  onStateChanged: (callback: (ui: PersistedUIState) => void) => () => void
  /** Activity marks per key, so another device's change to a different key is never overwritten. Desktop only. */
  /** `live`: the panes open in this window, sent near the cap so eviction keeps their marks. */
  patchActivityMarks?: (patch: ActivityMarkPatch, live?: readonly string[]) => Promise<void>
}
