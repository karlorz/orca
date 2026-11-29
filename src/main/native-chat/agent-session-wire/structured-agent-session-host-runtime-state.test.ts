import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { StructuredAgentSessionHostRuntimeState } from './host/structured-agent-session-host-runtime-state'
import { StructuredAgentRegistry } from './providers/structured-agent-registry'
import type { StructuredAgentSessionHostDeps } from './host/structured-agent-session-host-types'
import { recordingStructuredAgentSessionLogger } from './host/testing/structured-agent-session-logger.test-fixture'
import { createStructuredAgentSessionLogger } from './host/structured-agent-session-logger'

const NOW = 1_800_000_000_000

const stateDirectory = mkdtempSync(join(tmpdir(), 'orca-host-runtime-state-'))
afterAll(() => {
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

function reservedRecord(): AgentSessionRecord {
  return {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId: 'session-probe',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'folder'
    },
    provider: 'codex',
    providerHandleChain: [],
    accountHome: { variable: 'CODEX_HOME', path: '/tmp/codex' },
    lease: {
      sessionId: 'session-probe',
      runtimeKind: 'native',
      runtimeFence: 3,
      handoffStage: 'new-owner-proving',
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: 'spawn-probe',
      leaseDeadlineAt: NOW + 30_000,
      lastRenewedAt: NOW,
      handoffOperationId: 'op-1',
      claimKeyId: 'key-1',
      claimStatus: 'reserved',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: NOW,
    updatedAt: NOW
  }
}

function runtimeState(
  record: AgentSessionRecord | null,
  probeOwner: NonNullable<StructuredAgentSessionHostDeps['probeOwner']>
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: owner probes read only getRecord; no record mutation is exercised.
  const store = { getRecord: () => record } as unknown as AgentSessionRecordStore
  const deps = {
    store,
    adapter: {},
    agents: new StructuredAgentRegistry([]),
    journalDatabase: openTestJournalHostDatabase(stateDirectory),
    claimKeyId: 'key-1',
    probeOwner,
    logger: createStructuredAgentSessionLogger()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: owner probes and construction use only the supplied dependencies; no provider session is started.
  const hostDeps = deps as unknown as StructuredAgentSessionHostDeps
  return new StructuredAgentSessionHostRuntimeState(hostDeps, new Map())
}

function liveRecord(): AgentSessionRecord {
  const record = reservedRecord()
  record.lease.claimStatus = 'live'
  record.lease.ownerProcess = {
    hostId: 'local',
    pid: 4242,
    processStartTimeMs: NOW - 1_000,
    spawnToken: 'spawn-probe'
  }
  record.lease.handoffStage = null
  return record
}

describe('host runtime-state owner probe', () => {
  it('routes an ownerless reservation through the strict probe instead of fabricating proof', async () => {
    // Fabricated processless proof would permit a second writer on the same provider session.
    const probeOwner = vi.fn(async () => ({
      outcome: 'indeterminate' as const,
      reason: 'reservation named no process'
    }))
    const state = runtimeState(reservedRecord(), probeOwner)

    await expect(state.probeOwner('session-probe')).resolves.toEqual({
      outcome: 'indeterminate',
      reason: 'reservation named no process'
    })
    expect(probeOwner).toHaveBeenCalledTimes(1)
  })

  it('skips the probe for a released ownerless record acquisition never consults it for', async () => {
    const released = reservedRecord()
    released.lease.claimStatus = 'released'
    released.lease.handoffStage = null
    released.lease.reservedSpawnToken = null
    const probeOwner = vi.fn(async () => ({ outcome: 'indeterminate' as const, reason: 'x' }))
    const state = runtimeState(released, probeOwner)

    await expect(state.probeOwner('session-probe')).resolves.toEqual({
      outcome: 'reservation-unused'
    })
    expect(probeOwner).not.toHaveBeenCalled()
  })

  it('treats a session with no record at all as an unused reservation', async () => {
    const probeOwner = vi.fn(async () => ({ outcome: 'indeterminate' as const, reason: 'x' }))
    const state = runtimeState(null, probeOwner)

    await expect(state.probeOwner('session-probe')).resolves.toEqual({
      outcome: 'reservation-unused'
    })
    expect(probeOwner).not.toHaveBeenCalled()
  })

  it('does not force-close a provider for transient lease probe errors', async () => {
    const onEventSinkFailure = vi.fn()
    const log = recordingStructuredAgentSessionLogger()
    const probeOwner = vi.fn(async () => {
      throw new Error('lease probe unavailable')
    })
    const record = liveRecord()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lease renewal under test reads only listRecords and getRecord from the store.
    const deps = {
      store: {
        listLeaseHolders: () => [record],
        getRecord: () => record
      },
      adapter: {},
      agents: new StructuredAgentRegistry([]),
      journalDatabase: openTestJournalHostDatabase(stateDirectory),
      claimKeyId: 'key-1',
      probeOwner,
      logger: log.logger
    } as unknown as StructuredAgentSessionHostDeps
    const state = new StructuredAgentSessionHostRuntimeState(deps, new Map(), onEventSinkFailure)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime state owns this lease renewer; the test triggers its timer operation directly.
    const renewingState = state as unknown as { leaseRenewer: { renewNow: () => Promise<void> } }
    await renewingState.leaseRenewer.renewNow()

    expect(log.entries).toContainEqual(
      expect.objectContaining({
        fields: expect.objectContaining({
          scope: 'lease-renewal',
          sessionId: record.sessionId,
          error: expect.any(Error)
        })
      })
    )
    expect(onEventSinkFailure).not.toHaveBeenCalled()
  })
})
