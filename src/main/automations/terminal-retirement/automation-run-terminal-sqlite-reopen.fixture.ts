import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { buildProfileStateCutoverFixture } from '../../persistence/profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { createLiveProfileStateStore } from '../../persistence/profile-state/startup/profile-state-live-store-factory'
import type { Store } from '../../persistence/loading-store/store'
import type { ReadonlyAutomationRun } from '../../../shared/automations/history/automation-run'
import { AutomationChatAutoClose } from '../automation-chat-auto-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export const EPOCH = 1_900_000_000_000
export const RUN_ID = 'automation-run-fixture'
export const RECEIPT = { paneKey: 'pane-fixture', ptyId: 'pty-local', incarnationId: 'inc-fixture' }

export function seedDatabase(root: string, Authority = ProfileStateSqliteAuthority): void {
  const state = buildProfileStateCutoverFixture(root)
  state.settings = { ...state.settings, opencodeSessionCookie: '' }
  state.automations = state.automations.map((entry) => ({
    ...entry,
    dtstart: EPOCH,
    nextRunAt: EPOCH + 86_400_000
  }))
  const authority = new Authority(join(root, 'profile-state.db'), 'item148')
  try {
    authority.writeSerializedState(Buffer.from(JSON.stringify(state)))
  } finally {
    authority.close()
  }
}

export async function openLiveStore(
  root: string,
  workerPath: string,
  backupWorkerPath: string
): Promise<Store> {
  installFakeAppEnvironment({ getPath: () => root })
  const { store } = await createLiveProfileStateStore(
    {
      dataFile: join(root, 'orca-data.json'),
      databaseFile: join(root, 'profile-state.db'),
      profileId: 'item148'
    },
    { workerPath, backupWorkerPath }
  )
  return store
}

export function readRun(store: Store): ReadonlyAutomationRun {
  const run = store.listAutomationRuns().find((entry) => entry.id === RUN_ID)
  if (!run) {
    throw new Error('Fixture run was not loaded from SQLite')
  }
  return run
}

export function lifecycleController(
  store: Store,
  clock: () => number,
  work: 'busy' | 'idle' = 'busy'
) {
  const closer = new AutomationChatAutoClose(store, {} as OrcaRuntimeService, {
    now: clock,
    enableTerminalAutoClose: true,
    isRunTerminalEligible: () => true,
    observeRunTerminal: () => ({ work: { state: work } }),
    closeRunTerminal: async () => {
      throw new Error('Persistence fixture must never stop a process')
    }
  })
  return closer
}
