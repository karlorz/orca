import type { HandlerGroup } from './dispatch/handler-group-manifest'

export const FORK_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'fork-update',
    keys: ['update check', 'update apply'],
    load: async () => (await import('./workspaces/update.js')).UPDATE_HANDLERS
  },
  {
    name: 'fork-agent-session-control',
    keys: ['agent-session control-target', 'agent-session follow-up', 'agent-session stop'],
    load: async () =>
      (await import('./workspaces/agent-session-control.js')).AGENT_SESSION_CONTROL_HANDLERS
  },
  {
    name: 'fork-worktree-gc',
    keys: ['worktree gc'],
    load: async () => (await import('./workspaces/worktree-gc.js')).WORKTREE_GC_HANDLERS
  }
]
