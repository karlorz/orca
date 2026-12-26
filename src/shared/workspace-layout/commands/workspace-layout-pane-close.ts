import { layoutContainsLeafId } from '../terminal-topology/terminal-pane-tree'
import { applied, findTerminal, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf } from '../workspace-layout-command-types'
import {
  type LayoutTerminalTab,
  type WorkspaceLayout,
  type WorkspaceLayoutModel
} from '../workspace-layout-model'
import { retireTerminalPane } from './workspace-layout-removal'

function expectedIdentityMismatches(
  expected: string | undefined,
  live: string | undefined
): boolean {
  if (expected === undefined) {
    return false
  }
  return (live ?? null) !== expected
}

function holdingTerminalTab(
  workspace: WorkspaceLayout,
  leafId: string
): LayoutTerminalTab | undefined {
  return workspace.tabs.find(
    (entry): entry is LayoutTerminalTab =>
      entry.kind === 'terminal' && layoutContainsLeafId(entry.panes.root, leafId)
  )
}

/** Closing a pane that is already gone succeeds; the last pane closes its tab. */
export function closePane(model: WorkspaceLayoutModel, command: CommandOf<'closePane'>): Applied {
  const workspace = model.workspaces[command.workspace]
  const tab = workspace ? findTerminal(workspace, command.tabId) : undefined
  const fenced = command.expectedPtyId !== undefined || command.expectedIncarnationId !== undefined
  const holding = workspace ? holdingTerminalTab(workspace, command.leafId) : undefined
  if (fenced && holding && holding.id !== command.tabId) {
    return refuse('pane_in_other_tab')
  }
  if (!workspace || !tab || !layoutContainsLeafId(tab.panes.root, command.leafId)) {
    const leftover = workspace?.leaves?.[command.leafId]
    if (
      fenced &&
      leftover &&
      (expectedIdentityMismatches(command.expectedPtyId, leftover.ptyId) ||
        expectedIdentityMismatches(command.expectedIncarnationId, leftover.incarnationId))
    ) {
      return refuse('pane_structure_changed')
    }
    return applied(model, { alreadyClosed: true })
  }
  const leaf = workspace.leaves?.[command.leafId]
  if (
    expectedIdentityMismatches(command.expectedPtyId, leaf?.ptyId) ||
    expectedIdentityMismatches(command.expectedIncarnationId, leaf?.incarnationId)
  ) {
    return refuse('pane_structure_changed')
  }
  if (command.userPaneClose && tab.panes.root?.type === 'leaf') {
    return refuse('last_pane')
  }
  const ptyId = leaf?.ptyId
  const stoppedPtys = ptyId
    ? [
        {
          ptyId,
          worktreeId: workspace.worktreeId,
          ...(leaf.incarnationId ? { incarnationId: leaf.incarnationId } : {}),
          ...(fenced ? { requireExactIncarnation: true } : {})
        }
      ]
    : undefined
  const retired = retireTerminalPane(
    model,
    { workspaceKey: command.workspace, tab },
    command.leafId
  )
  const tabClosed = !retired.workspaces[command.workspace]!.tabs.some(
    (entry) => entry.id === tab.id
  )
  return applied(
    retired,
    { tabClosed },
    {
      stopPtyIds: fenced ? [] : ptyId ? [ptyId] : [],
      ...(stoppedPtys ? { stoppedPtys } : {})
    }
  )
}
