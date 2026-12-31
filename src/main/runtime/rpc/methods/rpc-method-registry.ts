import { DEFAULT_LAZY_RPC_METHOD_GROUPS, EAGER_RPC_METHODS } from './eager-rpc-method-registry'
import { BOT_RPC_METHODS } from './bot-rpc-methods'
import { PET_SPEAK_METHODS } from './pet-speak'
import { PLUGIN_LIST_METHODS } from './plugins/plugin-list-rpc'
import { PLUGIN_INSTALL_METHODS } from './plugins/plugin-install-methods'
import { PAIRED_SERVER_ASKS_METHODS } from './paired-server-asks/paired-server-asks-methods'
import { BROWSER_IDENTITY_METHODS } from './browser/browser-identity-rpc'
import { WORKSPACE_CLEANUP_RUNNER_METHODS } from './workspaces/workspace-cleanup-runner-methods'
import { WORKSPACE_CLEANUP_SCAN_METHODS } from './workspaces/workspace-cleanup-scan-method'
import { WORKSPACE_SPACE_METHODS } from './workspaces/workspace-space-methods'
import { WORKTREE_ARCHIVE_METHODS } from './workspaces/worktree-archive-methods'
import { AGENT_CONVERSATION_METHODS } from './agent-conversations/agent-conversation-methods'
import { SESSION_TAB_OPEN_FILE_METHOD } from './session-tabs/session-tab-open-file-method'
import { WORKTREE_AUTO_NAME_METHODS } from './workspaces/worktree-auto-name-methods'
import { AGENT_ACTIVITY_METHODS } from './workspaces/agent-activity-methods'

/** Every method a host can answer: the eager list and each lazy group's. */
export type RegisteredRpcMethod =
  | (typeof EAGER_RPC_METHODS)[number]
  | Awaited<ReturnType<(typeof DEFAULT_LAZY_RPC_METHOD_GROUPS)[number]['load']>>[number]

/** For tests and the params catalog; a host loads each group on its first call. */
export async function loadAllRpcMethods(): Promise<readonly RegisteredRpcMethod[]> {
  const methods: RegisteredRpcMethod[] = [...EAGER_RPC_METHODS]
  for (const group of DEFAULT_LAZY_RPC_METHOD_GROUPS) {
    methods.push(...(await group.load()))
  }
  return methods
}
