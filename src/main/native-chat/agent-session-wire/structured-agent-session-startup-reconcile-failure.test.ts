import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { structuredAgentSessionHeldStarts } from './startup/testing/structured-agent-session-held-start.test-fixture'
import { claudeAndCodexAgents } from './providers/testing/structured-agent-session-adapter-router.test-fixture'
import { neverThrowingStructuredAgentSessionLogger } from './host/structured-agent-session-logger'
import { cp, readdir, readFile, rm } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import {
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore,
  seedTestAgentSessionStoreFromNewerBuild
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { journalDomainDatabasePath as journalDatabasePath } from '../agent-session-journal/database/journal-host-database'
import { JOURNAL_NEWER_SCHEMA_MESSAGE } from '../agent-session-journal/replay/journal-open-failure'
import { StructuredAgentSessionHost } from './host/structured-agent-session-host'
import type { StructuredAgentSessionHostDeps } from './host/structured-agent-session-host-types'
import {
  createRestTestRig,
  REST_TEST_CALLER as CALLER,
  restTestSend,
  type RestTestRig
} from './host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from './host/testing/structured-agent-session-host-test-data.test-fixture'

const IO_ERROR = expect.objectContaining({ message: 'disk I/O error' })

const relaunchedRoots: string[] = []
const rigs: RestTestRig[] = []
const hosts: StructuredAgentSessionHost[] = []
async function setFailing(failing: boolean) {
  const directory = relaunchedRoots.at(-1)!
  await withTestAgentSessionDatabase(directory, (db) =>
    db.exec(
      failing
        ? "CREATE TRIGGER fail_record_write BEFORE UPDATE ON agent_session_records BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
        : 'DROP TRIGGER IF EXISTS fail_record_write'
    )
  )
}

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    await host.flushAllStreamedEvents().catch(() => {})
  }
  for (const rig of rigs.splice(0)) {
    await rig.dispose()
  }
  await Promise.all(
    relaunchedRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

async function relaunch(
  newer = false,
  probeOwner: StructuredAgentSessionHostDeps['probeOwner'] = async () => ({
    outcome: 'pid-absent'
  })
) {
  const dying = await createRestTestRig({ idleSweep: { intervalMs: 60_000 } })
  rigs.push(dying)
  const attached = await dying.host.attach(CALLER, hostTestAttachParams(null))
  expect(attached.ok).toBe(true)
  // Empty renewal drains prior record writes before crash-state copy.
  await dying.store.renewLeases([])
  const relaunched = `${dying.root}-relaunched`
  relaunchedRoots.push(relaunched)
  await cp(dying.root, relaunched, {
    recursive: true,
    filter: (source) => !source.includes('.lock')
  })
  await dying.host.flushAllStreamedEvents()
  if (newer) {
    await seedTestAgentSessionStoreFromNewerBuild(relaunched)
  }
  const journalDatabase = await openTestAgentSessionDatabase(relaunched)
  const store = newer
    ? AgentSessionRecordStore.open({
        journalDatabase,
        records: await journalDatabase.installRecords(),
        hostId: 'local',
        legacySessionTabIds: [],
        teammateHomeBots: () => []
      })
    : await openTestAgentSessionRecordStore(relaunched)
  const leaseReconcileLogged = vi.fn()
  const starts = structuredAgentSessionHeldStarts(() => host)
  const host = new StructuredAgentSessionHost({
    agents: claudeAndCodexAgents(),
    adapter: starts.wrap({
      ...dying.adapter,
      cancelTurn: async () => ({ cancelled: true }),
      answerPrompt: async ({ commit }) => commit(),
      setOption: async () => undefined
    }),
    logger: neverThrowingStructuredAgentSessionLogger({
      warn: (_message, fields) => {
        if (fields.scope === 'lease-reconcile') {
          leaseReconcileLogged(fields.error)
        }
      },
      error: () => undefined
    }),
    store,
    journalDatabase,
    claimKeyId: 'key-1',
    mintSpawnToken: () => 'spawn-next',
    probeOwner,
    stopOwnerProcess: () => {
      throw new Error('an owner not proven alive must not be stopped')
    },
    now: () => NOW
  })
  hosts.push(host)
  return { host, adapter: dying.adapter, store, stateDirectory: relaunched, leaseReconcileLogged }
}

it('reports a startup reconcile whose store write fails, and does not reject', async () => {
  const { host, store, leaseReconcileLogged } = await relaunch()

  await setFailing(true)
  await expect(host.reconcileRestartLeases()).resolves.toBeUndefined()

  expect(leaseReconcileLogged).toHaveBeenCalledOnce()
  expect(leaseReconcileLogged).toHaveBeenCalledWith(IO_ERROR)
  expect(store.getRecord(SESSION)?.lease.unreconciled).toBe(true)
})

it('reconciles the chat on its next send once the store can be written again', async () => {
  const { host, adapter, store, leaseReconcileLogged } = await relaunch()
  await setFailing(true)
  await host.reconcileRestartLeases()
  expect(leaseReconcileLogged).toHaveBeenCalledOnce()
  await setFailing(false)

  const request = restTestSend(
    'sent after a startup reconcile failed',
    store.getRecord(SESSION)?.lease.runtimeFence
  )
  await expect(host.send(CALLER, request)).resolves.toMatchObject({ ok: true })

  await vi.waitFor(() => expect(adapter.dispatch).toHaveBeenCalledOnce(), {
    timeout: 10_000
  })
  expect(store.getRecord(SESSION)?.lease.unreconciled).toBe(false)
  expect(leaseReconcileLogged).toHaveBeenCalledOnce()
  // Drain wind-down writes before removing the relaunched directory.
  await host.flushAllStreamedEvents()
})

it('adjudicates records a newer Orca wrote in memory only, and writes nothing', async () => {
  const { host, store, stateDirectory, leaseReconcileLogged } = await relaunch(true)
  expect(store.readOnly).toBe(true)
  const path = journalDatabasePath(stateDirectory)
  const bytes = await readFile(path)
  const files = await readdir(stateDirectory)

  await expect(host.reconcileRestartLeases()).resolves.toBeUndefined()

  expect(leaseReconcileLogged).not.toHaveBeenCalled()
  expect(store.getRecord(SESSION)?.lease).toMatchObject({
    unreconciled: false,
    claimStatus: 'released'
  })
  const after = await readFile(path)
  expect(after.length).toBe(bytes.length)
  expect(after.equals(bytes)).toBe(true)
  expect(await readdir(stateDirectory)).toEqual(files)
})

it('restores a chat for reading while the reconcile keeps failing, and reports it once', async () => {
  const { host, store, leaseReconcileLogged } = await relaunch()
  await setFailing(true)
  await host.reconcileRestartLeases()

  await expect(readRestoredChat(host)).resolves.toBeUndefined()

  expect(host.hasSession(SESSION)).toBe(true)
  expect(store.getRecord(SESSION)?.lease.unreconciled).toBe(true)
  expect(leaseReconcileLogged).toHaveBeenCalledOnce()
  expect(leaseReconcileLogged).toHaveBeenCalledWith(IO_ERROR)
})

it('refuses a send over records a newer Orca wrote without starting an agent', async () => {
  const { host, adapter } = await relaunch(true)
  await host.reconcileRestartLeases()

  const request = restTestSend('sent to a chat a newer Orca saved')
  await expect(host.send(CALLER, request)).resolves.toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_unknown',
      details: { reason: 'outcomeUnknown' }
    }
  })
  expect(adapter.dispatch).not.toHaveBeenCalled()
})

it('opens no chat from records a newer Orca wrote, and writes nothing trying', async () => {
  const { host, stateDirectory, leaseReconcileLogged } = await relaunch(true)
  const path = journalDatabasePath(stateDirectory)
  const bytes = await readFile(path)

  await expect(readRestoredChat(host)).rejects.toMatchObject({
    refusal: {
      code: 'agent_session_journal_unreadable',
      details: { reason: 'journalWrittenByNewerOrca' },
      message: JOURNAL_NEWER_SCHEMA_MESSAGE
    }
  })

  expect(host.hasSession(SESSION)).toBe(false)
  expect(leaseReconcileLogged).not.toHaveBeenCalled()
  const after = await readFile(path)
  expect(after.length).toBe(bytes.length)
  expect(after.equals(bytes)).toBe(true)
})

it('restores a chat for reading when resolving its recovery cannot write the store', async () => {
  const { host, store, leaseReconcileLogged } = await relaunch(false, async () => ({
    outcome: 'indeterminate',
    reason: 'probe'
  }))
  await host.reconcileRestartLeases()
  expect(store.getRecord(SESSION)?.lease.handoffStage).toBe('recovering')
  await setFailing(true)

  await expect(readRestoredChat(host)).resolves.toBeUndefined()

  expect(host.hasSession(SESSION)).toBe(true)
  expect(store.getRecord(SESSION)?.lease.handoffStage).toBe('recovering')
  expect(leaseReconcileLogged).toHaveBeenCalledOnce()
  expect(leaseReconcileLogged).toHaveBeenCalledWith(IO_ERROR)
})

it.each([
  ['startup reconcile', (host: StructuredAgentSessionHost) => host.reconcileRestartLeases()],
  ['read restore', (host: StructuredAgentSessionHost) => readRestoredChat(host)]
])('keeps the %s resolving when the logger throws', async (_step, read) => {
  const { host, leaseReconcileLogged } = await relaunch()
  const sinkError = new Error('error sink failed')
  leaseReconcileLogged.mockImplementation(() => {
    throw sinkError
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await setFailing(true)
  try {
    await expect(read(host)).resolves.toBeUndefined()

    expect(leaseReconcileLogged).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('chat lease bookkeeping for a read failed'),
      expect.objectContaining({ error: IO_ERROR, loggerError: sinkError })
    )
  } finally {
    warn.mockRestore()
  }
})

async function readRestoredChat(host: StructuredAgentSessionHost): Promise<void> {
  await host.seedSessionTabs([SESSION])
  await host.conversation(SESSION)
}
