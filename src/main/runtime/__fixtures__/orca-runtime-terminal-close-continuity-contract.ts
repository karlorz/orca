import type { Mock } from 'vitest'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { makeDeferred } from './orca-runtime-terminal-close-continuity-state-fixture'

export type CloseContinuityHarness = {
  runtime: OrcaRuntimeService
  acknowledged: ReturnType<typeof makeDeferred>
  closeTerminal: Mock<(...args: unknown[]) => unknown>
  closeTerminalPane: Mock<(...args: unknown[]) => unknown>
  closeTerminalTab: Mock<(...args: unknown[]) => unknown>
  flushOrThrow: Mock<() => void>
  kill: Mock<(ptyId: string) => boolean>
  stopAndWait: Mock<(ptyId: string, ...args: unknown[]) => Promise<boolean | void>>
  syncCanaryGraph: () => void
  syncEmptyGraph: () => void
  syncFixtureGraph: () => void
  syncFixtureTabWithoutLeaf: () => void
  syncSplitFixtureGraph: () => void
  getSession: () => WorkspaceSessionState
  editSession: (edit: (session: WorkspaceSessionState) => WorkspaceSessionState) => void
  makeSessionUnavailable: () => void
  removeVictimFromInventory: () => void
  retirePersistedTab: () => void
  setCloseTerminalTabAction: (action: () => void | Promise<void>) => void
  rejectTerminalTabClose: (error: Error) => void
  rejectPersistenceFlush: (error: Error) => void
  setVerifiedStopResult: (result: boolean | Error) => void
  setStopAndWaitAction: (action: (stoppingPtyId: string) => void | Promise<void>) => void
  replaceIncarnation: (next: string) => void
  replacePersistedIncarnation: (next: string) => void
}

export type CloseContinuityOptions = {
  ptyId?: string
  publishMobileSurface?: boolean
  registerPtyBacked?: boolean
  includeCanary?: boolean
}
