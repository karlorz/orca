// @orca-isolated-worker: production subsystem bindings retain global listeners.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { loadBotSubsystems } from '../../runtime/construction/bot-subsystems-slot'
import { Store } from '../../persistence/loading-store/store'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { composeDesktopAutomationService } from '../../core-desktop/desktop-automation-service'
import { createRuntimeAutomationService } from '../runtime-automation-service'
import type { AutomationService } from '../automation-service'
import { startOrcadAutomations } from '../../orcad/host-runtime/orcad-automations'
import { defaultAutomationChatAutoCloseHost } from '../automation-chat-auto-close-host'
import type { AutomationUsageClient } from '../../../shared/backend/backend-service-contract'
import {
  EPOCH,
  RECEIPT,
  RUN_ID,
  readRun,
  seedDatabase
} from './automation-run-terminal-sqlite-reopen.fixture'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const roots: string[] = []
const stores: Store[] = []
const services: AutomationService[] = []
beforeAll(() => loadBotSubsystems())

afterEach(async () => {
  const failures: unknown[] = []
  try {
    for (const service of services.splice(0)) {
      try {
        service.stop()
      } catch (error) {
        failures.push(error)
      }
    }
    for (const store of stores.splice(0)) {
      try {
        await store.flushPendingOrThrowAsync()
      } catch (error) {
        failures.push(error)
      } finally {
        try {
          await store.freezeWritesAsync()
        } catch (error) {
          failures.push(error)
        }
      }
    }
    for (const root of roots.splice(0)) {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch (error) {
        failures.push(error)
      }
    }
  } finally {
    vi.restoreAllMocks()
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Eligibility fixture cleanup failed')
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-item148-eligibility-'))
  roots.push(root)
  installFakeAppEnvironment({ getPath: () => root })
  seedDatabase(root)
  const store = new Store({
    dataFile: join(root, 'orca-data.json'),
    profileStateAuthority: new ProfileStateSqliteAuthority(
      join(root, 'profile-state.db'),
      'item148'
    )
  })
  stores.push(store)
  const port = {
    setAutomationService: (service: AutomationService) => {
      services.push(service)
    },
    observeAutomationRunTerminal: () => ({ work: { state: 'idle' as const } }),
    closeAutomationRunTerminal: async () => {
      throw new Error('No due retirement in eligibility fixture')
    },
    canOpenRunTerminals: () => false,
    bots: { enabled: () => false, list: () => [] },
    getTerminalHandleForPaneKey: () => null,
    getAgentStatusRowsForPane: () => [],
    subscribeAgentStatusRowChanges: () => () => {},
    notifyAutomationsChanged: () => {}
  }
  return { store, port, runtime: port as unknown as OrcaRuntimeService }
}

const usage = {} as AutomationUsageClient
const native = (serve: boolean) => ({
  isServeMode: () => serve,
  isQuitting: () => false,
  isNativeUpdateInstallUnderWay: () => false
})

function latestService(): AutomationService {
  const service = services.at(-1)
  if (!service?.chatAutoClose) {
    throw new Error('Real production factory did not attach its auto-close controller')
  }
  return service
}

it('desktop locality admission persists an idle deadline through its real factory', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(EPOCH)
  const { store, runtime } = fixture()
  const handle = composeDesktopAutomationService(runtime, store, usage, usage, native(false))
  try {
    const closer = latestService().chatAutoClose!
    await closer.trackTerminal(RUN_ID, RECEIPT)
    await store.flushPendingOrThrowAsync()
    expect(readRun(store).terminalAutoClose).toMatchObject({
      ...RECEIPT,
      closesAt: EPOCH + 120_000,
      firstEnableGraceVersion: 1,
      kept: false
    })
    expect(closer.readTerminal(RECEIPT.paneKey)).toMatchObject({ automation: true })
  } finally {
    handle.stop()
  }
})

it('desktop serve mode leaves the terminal lifecycle unarmed', async () => {
  const { store, runtime } = fixture()
  const handle = composeDesktopAutomationService(runtime, store, usage, usage, native(true))
  try {
    const closer = latestService().chatAutoClose!
    await closer.trackTerminal(RUN_ID, RECEIPT)
    expect(readRun(store).terminalAutoClose?.closesAt).toBeNull()
    expect(readRun(store).terminalAutoClose?.firstEnableGraceVersion).toBeUndefined()
    expect(closer.readTerminal(RECEIPT.paneKey)).toBeNull()
  } finally {
    handle.stop()
  }
})

it('shared factory omission preserves disabled terminal admission', async () => {
  const { store, runtime } = fixture()
  const service = createRuntimeAutomationService({
    store,
    runtime,
    allowRemoteHostScheduling: false
  })
  await service.chatAutoClose!.trackTerminal(RUN_ID, RECEIPT)
  expect(readRun(store).terminalAutoClose?.closesAt).toBeNull()
  expect(service.chatAutoClose!.readTerminal(RECEIPT.paneKey)).toBeNull()
})

it('headless entrypoint retains disabled terminal admission and enabled future schedules', async () => {
  const { store, runtime } = fixture()
  const cleanups: (() => void)[] = []
  const service = startOrcadAutomations(
    runtime,
    store,
    { claudeUsage: usage, codexUsage: usage },
    (cleanup) => cleanups.push(cleanup)
  )
  try {
    await service.chatAutoClose!.trackTerminal(RUN_ID, RECEIPT)
    expect(readRun(store).terminalAutoClose?.closesAt).toBeNull()
    expect(service.chatAutoClose!.readTerminal(RECEIPT.paneKey)).toBeNull()
    expect(store.listAutomations()[0]).toMatchObject({
      enabled: true,
      nextRunAt: EPOCH + 86_400_000
    })
  } finally {
    for (const cleanup of cleanups) {
      cleanup()
    }
  }
})

it('remote metadata and a missing runtime close port fail production ownership admission', async () => {
  const { store, runtime, port } = fixture()
  const host = defaultAutomationChatAutoCloseHost(runtime, store)
  const local = { ...RECEIPT, workspaceId: 'repo-local::/fixture/local' }
  expect(host.isRunTerminalEligible!(local)).toBe(true)
  expect(
    host.isRunTerminalEligible!({ ...local, workspaceId: 'repo-remote::/fixture/remote' })
  ).toBe(false)
  expect(host.isRunTerminalEligible!({ ...local, workspaceId: 'missing::/fixture/absent' })).toBe(
    false
  )
  const unarmed = { ...port, closeAutomationRunTerminal: undefined }
  const missing = defaultAutomationChatAutoCloseHost(
    unarmed as unknown as OrcaRuntimeService,
    store
  )
  expect(missing.isRunTerminalEligible!(local)).toBe(false)
})
