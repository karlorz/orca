// Bind panes before registration so main can resolve them immediately; unbound registration throws in tests/dev and ships without a pane.

import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'

export function assertPaneBoundAtRegistration(
  ptyId: string,
  claimedPaneKey: string,
  boundPaneKey: string | null
): void {
  if (import.meta.env.MODE !== 'test' && import.meta.env.MODE !== 'development') {
    return
  }
  if (boundPaneKey !== null) {
    return
  }
  const message = `pane_unbound_at_registration: ${ptyId} registered for ${claimedPaneKey} before main's layout bound it`
  if (import.meta.env.MODE === 'test') {
    throw new Error(message)
  }
  console.error(`[layout] ${message}`)
}

/** Skip when main already holds the pane, unless this PTY just crossed worktrees. */
export function assertBindFirstAfterMain(
  ptyId: string,
  paneKey: string | null,
  previousWorktreeId: string | undefined,
  worktreeId: string,
  gate: {
    session: unknown
    hosted: boolean
    holds: boolean | null | undefined
    bound: string | null
  }
): void {
  if (!paneKey || !gate.session || gate.hosted) {
    return
  }
  const crossed = previousWorktreeId !== undefined && previousWorktreeId !== worktreeId
  if (!crossed && gate.holds === true) {
    return
  }
  assertPaneBoundAtRegistration(ptyId, paneKey, crossed ? null : gate.bound)
}

/** A paired server's workspace: main's index leaves it out, as that server owns its layout. */
export function isRuntimeHostedWorkspace(hostId: WorkspaceSessionPartitionId | null): boolean {
  return hostId !== null && parseExecutionHostId(hostId)?.kind === 'runtime'
}
