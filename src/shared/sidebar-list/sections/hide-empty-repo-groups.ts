import {
  NO_HIDDEN_PROJECTS,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { WorktreeGroupBy } from '../row-types'

/** Repo grouping drops empty sections once a project filter is active over visible projects. */
export function shouldHideEmptyRepoGroups(inputs: {
  groupBy: WorktreeGroupBy
  projectGroups: readonly ProjectGroup[]
  filterRepoIds: readonly string[]
  hiddenProjects?: HiddenProjects
}): boolean {
  return (
    inputs.groupBy === 'repo' &&
    inputs.projectGroups.length > 0 &&
    withoutHiddenFilterRepoIds(inputs.filterRepoIds, inputs.hiddenProjects ?? NO_HIDDEN_PROJECTS)
      .length > 0
  )
}
