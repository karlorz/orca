import type { WorkspaceRunContext } from '../../shared/work-items/task-source-context'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'
import { getExplicitTarget } from './automation-target-flags'

export async function resolveDefaultTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: Parameters<CommandHandler>[0]['client']
): Promise<{ repo?: string; workspace?: string; runContext?: WorkspaceRunContext }> {
  const target = await getExplicitTarget(flags, cwd, client)
  if (target.repo || target.workspace || client.isRemote) {
    return target
  }
  try {
    return { workspace: await resolveCurrentWorktreeSelector(cwd, client, 'workspace') }
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'selector_ambiguous') {
      throw error
    }
    return {}
  }
}
