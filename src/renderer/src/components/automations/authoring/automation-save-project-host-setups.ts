import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AutomationSaveContext } from './automation-save-context'
export function automationSaveProjectHostSetups(
  context: AutomationSaveContext,
  hostReady: boolean
) {
  const {
    local: { draft },
    destinationForm: { dialogRepos },
    store: { projectHostSetups }
  } = context
  const selectedRepos = dialogRepos.filter((repo) => repo.id === draft.projectId)
  const setupHostId =
    hostReady && selectedRepos.length === 1 ? getRepoExecutionHostId(selectedRepos[0]) : undefined
  const setupProjectHostSetups = setupHostId
    ? projectHostSetups.filter(
        (candidate) => candidate.repoId !== draft.projectId || candidate.hostId === setupHostId
      )
    : projectHostSetups
  return { setupHostId, setupProjectHostSetups }
}
