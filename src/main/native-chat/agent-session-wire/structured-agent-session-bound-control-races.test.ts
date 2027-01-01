import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { HOST_TEST_SESSION } from './host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  BOUND_CALLER,
  BOUND_NATIVE,
  boundSend,
  boundStop,
  openBoundControlRig,
  controlReceiptOf
} from './structured-agent-session-bound-control.test-fixture'
import { randomUUID } from 'node:crypto'
import { SqlAgentSessionJournal } from '../agent-session-journal/store/journal-sql-store'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  JOURNAL_SQL_MAX_TRACKED_SESSION_LANES,
  type JournalSqlLaneCut,
  type JournalSqlLaneGuard
} from '../agent-session-journal/database/journal-sql-database'

let rig: Awaited<ReturnType<typeof openBoundControlRig>>

beforeEach(async () => {
  rig = await openBoundControlRig()
})

afterEach(async () => {
  await rig.dispose()
})

describe('bound-control races on real serialization lane and live ACP child', () => {
  it('rejects a send queued on the session lane when the child closes before the lane runs', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'queued then child closed')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve
    })
    const held = rig.host.serialize(HOST_TEST_SESSION, async () => {
      entered()
      await gate
    })
    await enteredGate
    const beforePrompts = rig.promptFrames().length
    const pending = rig.host.send(BOUND_CALLER, params)
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      await rig.adapter.closeSession(target.sessionId)
    } finally {
      release()
      await held
    }

    expect(await pending).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  })

  it('rejects a lane-admitted send whose child closed while the lane was held', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'held lane close')
    const beforePrompts = rig.promptFrames().length
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve
    })
    const held = rig.host.serialize(HOST_TEST_SESSION, async () => {
      entered()
      await gate
    })
    await enteredGate
    const pending = rig.host.send(BOUND_CALLER, params)
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      await rig.adapter.closeSession(target.sessionId)
    } finally {
      release()
      await held
    }

    expect(await pending).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  })

  it('serializes concurrent distinct bound sends without writing unproven provider prompts', async () => {
    const target = await rig.target()
    const beforePrompts = rig.promptFrames().length
    const firstParams = boundSend(target, 'concurrent-a')
    const secondParams = boundSend(target, 'concurrent-b')
    const results = await Promise.all([
      rig.host.send(BOUND_CALLER, firstParams),
      rig.host.send(BOUND_CALLER, secondParams)
    ])
    expect(results.some((r) => r.ok)).toBe(true)
    // Bound provider writes are held fail-closed: at least one admitted operation returns correlated
    // unconfirmed receipt with zero prompt frames, and none may write to the provider.
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    for (const r of results) {
      if (r.ok) {
        expect(controlReceiptOf(r.value)?.state).toBe('unconfirmed')
        expect([
          firstParams.envelope.clientOperationId,
          secondParams.envelope.clientOperationId
        ]).toContain(controlReceiptOf(r.value)?.clientOperationId)
      }
    }
  })

  it('refuses a Stop target whose turn ended before the lane ran without cancelling later work', async () => {
    const turn = await rig.startRealTurn('race stop turn')
    const target = await rig.target()
    expect(target.turnId).not.toBeNull()

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve
    })
    const held = rig.host.serialize(HOST_TEST_SESSION, async () => {
      entered()
      await gate
    })
    await enteredGate
    const pending = rig.host.cancel(BOUND_CALLER, boundStop(target))
    const cancelFramesBeforeRelease = rig.cancelFrames().length
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      // Complete provider turn and observe adapter binding outside the held host lane (no controlTarget poll).
      await rig.completeTurnOutsideLane(turn.id, 'end_turn')
    } finally {
      release()
      await held
    }

    const result = await pending
    expect(rig.cancelFrames()).toHaveLength(cancelFramesBeforeRelease)
    expect(result.ok).toBe(false)

    // Later real work starts cleanly and is never interrupted by the stale Stop.
    const later = await rig.startRealTurn('later work after stale stop')
    expect(later.id).not.toBe(turn.id)
    await vi.waitFor(() => {
      const binding = rig.adapter.controlBinding(HOST_TEST_SESSION)
      if (!binding || binding.turnId === null) {
        throw new Error('later turn not active yet')
      }
    })
    expect(rig.cancelFrames()).toHaveLength(cancelFramesBeforeRelease)
  })

  it('refuses a target invalidated after host validation at the final provider boundary and matches failure receipt', async () => {
    const target = await rig.target()
    const params = boundSend(target, 'stale after host validate')
    const beforePrompts = rig.promptFrames().length
    const session = rig.session()
    if (!session) {
      throw new Error('expected open host session')
    }
    const expectedItemId = agentJournalSubmissionKey(params.envelope.clientOperationId)
    const realItemBody = session.journal.reads.itemBody.bind(session.journal.reads)
    let intercepted = false
    const spy = vi
      .spyOn(session.journal.reads, 'itemBody')
      .mockImplementation(async (itemId) => {
        const value = await realItemBody(itemId)
        // beginSubmissionHandover's first read runs after host validate and performSend committed submission.
        if (!intercepted && itemId === expectedItemId) {
          const written = await session.journal.reads.submission(params.envelope.clientOperationId)
          expect(written).not.toBeNull()
          intercepted = true
          // Start a real provider turn directly on the adapter (outside host lane): same child generation,
          // but live binding turnId changes before our bound commit's beforePromptWrite guard.
          const interference = await rig.adapter.dispatch({
            sessionId: target.sessionId,
            clientMessageId: 'interfering-provider-turn-1',
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'interfering provider turn' }]
            },
            fence: target.runtimeFence
          })
          expect(interference.state).toBe('admitted')
          await vi.waitFor(
            () => {
              const binding = rig.adapter.controlBinding(target.sessionId)
              if (!binding || (binding.turnId === null && binding.canFollowUp)) {
                throw new Error('interfering turn not active on binding yet')
              }
            },
            { timeout: 5_000, interval: 20 }
          )
        }
        return value
      })

    const result = await (async () => {
      try {
        return await rig.host.send(BOUND_CALLER, params)
      } finally {
        spy.mockRestore()
      }
    })()

    expect(intercepted).toBe(true)
    // Only the interfering turn's single prompt reached transport; stale bound send wrote zero prompts.
    expect(rig.promptFrames()).toHaveLength(beforePrompts + 1)
    expect(result.ok).toBe(true)
    if (result.ok && 'submission' in result.value) {
      expect(result.value.submission.dispatchState).toBe('rejected')
      expect(controlReceiptOf(result.value)?.state).toBe('unconfirmed')
      expect(controlReceiptOf(result.value)?.clientOperationId).toBe(
        params.envelope.clientOperationId
      )
    }

    // Replay answers from persisted receipt and never retries the unwritten follow-up.
    const replay = await rig.host.send(BOUND_CALLER, params)
    expect(replay).toMatchObject({ ok: true, replayed: true })
    if (replay.ok) {
      expect(controlReceiptOf(replay.value)?.state).toBe('unconfirmed')
    }
    expect(rig.promptFrames()).toHaveLength(beforePrompts + 1)
    await rig.answerOldestUnansweredPrompt('end_turn')
  }, 20_000)

  it('fails closed when child closes during the controlTarget read own awaited boundary', async () => {
    const priorTarget = await rig.target()
    const session = rig.session()
    if (!session) {
      throw new Error('expected open host session')
    }
    const realPending = session.journal.reads.pendingSubmissions.bind(session.journal.reads)
    let closedInsideAwait = false
    const spy = vi
      .spyOn(session.journal.reads, 'pendingSubmissions')
      .mockImplementation(async () => {
        const rows = await realPending()
        if (!closedInsideAwait) {
          closedInsideAwait = true
          // Close real adapter session while controlTarget.read is suspended at its awaited boundary.
          await rig.adapter.closeSession(HOST_TEST_SESSION)
        }
        return rows
      })

    const result = await (async () => {
      try {
        return await rig.controlResult(BOUND_NATIVE)
      } finally {
        spy.mockRestore()
      }
    })()

    expect(closedInsideAwait).toBe(true)
    expect(result.supported).toBe(false)
    if (!result.supported) {
      expect(result.reason).toBe('inFlightUnresolved')
    }
    const beforePrompts = rig.promptFrames().length
    expect(await rig.host.send(BOUND_CALLER, boundSend(priorTarget))).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  })

  it('rotates token/revision when same identity fields recur after a turn cycle so stale token cannot authorize', async () => {
    const first = await rig.target()
    const turn = await rig.startRealTurn('aba token cycle')
    await rig.completeTurnOutsideLane(turn.id, 'end_turn')
    await vi.waitFor(async () => {
      const current = await rig.controlResult()
      if (!current.supported || !current.canFollowUp) {
        throw new Error('session not idle after turn cycle')
      }
    })
    const second = await rig.target()

    const { token: _t1, revision: _r1, ...identityFirst } = first
    const { token: _t2, revision: _r2, ...identitySecond } = second
    expect(identitySecond).toEqual(identityFirst)
    expect(second.token).not.toBe(first.token)
    expect(second.revision).toBeGreaterThan(first.revision)

    // Prior target with identical identity fields but superseded token/revision is refused with zero effect.
    const beforePrompts = rig.promptFrames().length
    expect(await rig.host.send(BOUND_CALLER, boundSend(first, 'stale aba token'))).toMatchObject({
      ok: false
    })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)

    // Fresh target passes admission (ok) while provider write stays held fail-closed with zero prompts.
    const freshResult = await rig.host.send(BOUND_CALLER, boundSend(second, 'fresh current token'))
    expect(freshResult.ok).toBe(true)
    if (freshResult.ok) {
      expect(controlReceiptOf(freshResult.value)?.state).toBe('unconfirmed')
    }
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
  }, 20_000)

  it('keeps caller and target binding isolated across reacquire-like native identity change', async () => {
    const target = await rig.target()
    await rig.adapter.closeSession(target.sessionId)
    await vi.waitFor(async () => {
      expect((await rig.controlResult()).supported).toBe(false)
    })
    expect(await rig.host.send(BOUND_CALLER, boundSend(target))).toMatchObject({ ok: false })
  })
})


const GUARD_TEST_CUT: JournalSqlLaneCut = {
  physicalEpoch: 'guard-phys-epoch',
  physicalSequence: 42,
  publicEpoch: 'guard-pub-epoch',
  publicSequence: 42
}

/** Bounds test wait time and always clears its timer; never leaves a hanging barrier assertion open. */
function bounded<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${label}`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

describe('A5 B1 control-target snapshot invalidation and process-local database lane guard/barrier cases (test callbacks on real lane)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('invalidates cached target tokens on unresolvable and ambiguous resolve results and mints fresh tokens on restore', async () => {
    const beforePrompts = rig.promptFrames().length
    const realList = rig.store.listRecords.bind(rig.store)

    // Unresolvable branch: matches.length === 0 -> 'unresolvable' and cached snapshot deleted.
    const first = await rig.target()
    vi.spyOn(rig.store, 'listRecords').mockImplementation(() => [])
    const unres = await rig.controlResult()
    expect(unres).toMatchObject({ supported: false, reason: 'unresolvable' })
    vi.restoreAllMocks()

    const send1 = await rig.host.send(BOUND_CALLER, boundSend(first, 'stale after unresolvable'))
    expect(send1).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    const afterUnres = await rig.target()
    expect(afterUnres.token).not.toBe(first.token)
    expect(afterUnres.revision).toBeGreaterThan(first.revision)

    // Ambiguous branch before serialize: two records share the same grok native handle head.
    const records = realList()
    const grokRecord = records.find((r) => r.sessionId === first.sessionId)
    if (!grokRecord) throw new Error('expected grok host record')
    vi.spyOn(rig.store, 'listRecords').mockImplementation(() => [
      ...realList(),
      { ...grokRecord, sessionId: `${first.sessionId}-ambiguous-peer` }
    ])
    const amb = await rig.controlResult()
    expect(amb).toMatchObject({ supported: false, reason: 'ambiguous' })
    vi.restoreAllMocks()

    const send2 = await rig.host.send(BOUND_CALLER, boundSend(afterUnres, 'stale after ambiguous'))
    expect(send2).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    const afterAmb = await rig.target()
    expect(afterAmb.token).not.toBe(afterUnres.token)
    expect(afterAmb.revision).toBeGreaterThan(afterUnres.revision)
  }, 20_000)

  it('invalidates cached target tokens on inside-lane currentMatches ambiguity branch', async () => {
    const prior = await rig.target()
    const beforePrompts = rig.promptFrames().length
    const realList = rig.store.listRecords.bind(rig.store)
    const grokRecord = realList().find((r) => r.sessionId === prior.sessionId)
    if (!grokRecord) throw new Error('expected grok host record')

    let inLane = false
    let laneCalls = 0
    const realSerialize = rig.host.serialize.bind(rig.host)
    vi.spyOn(rig.host, 'serialize').mockImplementation(
      // SAFETY: wrapper preserves generic serialize signature by forwarding sessionId and task to original.
      (async (sessionId: string, task: () => Promise<unknown>) => {
        laneCalls += 1
        return realSerialize(sessionId, async () => {
          inLane = true
          try {
            return await task()
          } finally {
            inLane = false
          }
        })
      }) as never
    )
    vi.spyOn(rig.store, 'listRecords').mockImplementation(() =>
      inLane
        ? [...realList(), { ...grokRecord, sessionId: `${prior.sessionId}-inside-lane-dup` }]
        : realList()
    )
    try {
      const inside = await rig.host.controlTarget({
        provider: 'grok',
        nativeSessionId: BOUND_NATIVE
      })
      expect(inside).toEqual({ supported: false, reason: 'ambiguous' })
      expect(laneCalls).toBeGreaterThanOrEqual(1)
    } finally {
      vi.restoreAllMocks()
    }

    const send3 = await rig.host.send(
      BOUND_CALLER,
      boundSend(prior, 'stale after inside-lane ambiguity')
    )
    expect(send3).toMatchObject({ ok: false })
    expect(rig.promptFrames()).toHaveLength(beforePrompts)
    const restored = await rig.target()
    expect(restored.token).not.toBe(prior.token)
    expect(restored.revision).toBeGreaterThan(prior.revision)
  }, 20_000)

  it('invalidates a live guard on foreign unclassified lane admission while letting the foreign write succeed', async () => {
    const database = rig.host.deps.journalDatabase
    const key = `foreign-lane-${randomUUID()}`
    const ownerToken = 'guard-owner-token'
    const guard = database.beginSessionLaneGuard(key, ownerToken)
    expect(database.sessionLaneGuardSnapshot(guard)?.valid).toBe(true)

    const foreign = await database.serialize(key, async () => 'foreign-ok')
    expect(foreign).toBe('foreign-ok')
    const snap = database.sessionLaneGuardSnapshot(guard)
    expect(snap?.valid).toBe(false)
    expect(snap?.reason).toBe('unclassified_admission')
    expect(database.laneAdmissionState(key).pending).toBe(0)
    let admitRan = false
    expect(
      await database.runSessionLaneBarrier(
        guard,
        ownerToken,
        GUARD_TEST_CUT,
        async () => GUARD_TEST_CUT,
        () => {
          admitRan = true
          return 'NO'
        }
      )
    ).toBeNull()
    expect(admitRan).toBe(false)
  })

  it('refuses cross-handle ownerToken mismatch without classifying as own write and invalidates the guard', async () => {
    const database = rig.host.deps.journalDatabase
    const key = `owner-token-mismatch-${randomUUID()}`
    const ownerToken = 'real-owner-token'
    const guard = database.beginSessionLaneGuard(key, ownerToken)
    try {
      const out = await database.serialize(key, async () => 'ran-on-lane', {
        guard,
        ownerToken: 'different-handle-owner-token',
        kind: 'write'
      })
      expect(out).toBe('ran-on-lane')
      const snap = database.sessionLaneGuardSnapshot(guard)
      expect(snap?.ownWriteAdmissions).toBe(0)
      expect(snap?.valid).toBe(false)
      expect(snap?.reason).toBe('unclassified_admission')
      expect(
        await database.runSessionLaneBarrier(
          guard,
          ownerToken,
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          () => 'NO'
        )
      ).toBeNull()

      // Barrier called with wrong ownerToken also fails closed and never calls admitSync.
      const guard2 = database.beginSessionLaneGuard(key, ownerToken)
      let ran = false
      expect(
        await database.runSessionLaneBarrier(
          guard2,
          'wrong-owner',
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          () => {
            ran = true
            return 'NO'
          }
        )
      ).toBeNull()
      expect(ran).toBe(false)
      database.closeSessionLaneGuard(guard2)
    } finally {
      database.closeSessionLaneGuard(guard)
    }
  })

  it('invalidates one journal handle guard when a second real journal handle on the same session writes unguarded', async () => {
    const base = rig.session()?.journal
    if (!base) throw new Error('expected host journal')
    const database = rig.host.deps.journalDatabase
    const identity = { ...base.identity, sessionId: `two-handle-${randomUUID()}` }
    const j1 = await SqlAgentSessionJournal.open({ database, identity })
    const j2 = await SqlAgentSessionJournal.open({ database, identity })
    const guard1 = j1.beginLaneGuard()
    try {
      expect(j1.observationHandle()).not.toBe(j2.observationHandle())
      expect(j1.laneGuardSnapshot(guard1)?.valid).toBe(true)
      // j2 runs a real worker write on the same session lane without guard1's admission: unclassified.
      await j2.write({ kind: 'edit-lease', operation: { kind: 'release-owner' } })
      expect(j1.laneGuardSnapshot(guard1)?.valid).toBe(false)
      const expectedCut = {
        physicalEpoch: j1.physicalCursor().epoch,
        physicalSequence: j1.physicalCursor().sequence,
        publicEpoch: j1.cursor().epoch,
        publicSequence: j1.cursor().sequence
      }
      const readCut = async () => {
        const phys = await j1.reads.physicalCursor()
        return {
          physicalEpoch: phys.epoch,
          physicalSequence: phys.sequence,
          publicEpoch: j1.cursor().epoch,
          publicSequence: j1.cursor().sequence
        }
      }
      expect(await j1.runLaneBarrier(guard1, expectedCut, readCut, () => 'NO')).toBeNull()
      expect(j1.laneGuardSnapshot(guard1)?.reason).toBe('unclassified_admission')
    } finally {
      j1.closeLaneGuard(guard1)
      await j1.close().catch(() => undefined)
      await j2.close().catch(() => undefined)
    }
  }, 20_000)

  it('invalidates competing guards symmetrically on two interleaving guards on one session', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'shared-owner'
    for (const firstIsA of [true, false]) {
      const key = `two-guards-${firstIsA}-${randomUUID()}`
      const gA = database.beginSessionLaneGuard(key, ownerToken)
      const gB = database.beginSessionLaneGuard(key, ownerToken)
      const first = firstIsA ? gA : gB
      const second = firstIsA ? gB : gA
      try {
        expect(database.laneAdmissionState(key).liveGuards).toBe(2)
        expect(
          await database.serialize(key, async () => 'first-write', {
            guard: first,
            ownerToken,
            kind: 'write'
          })
        ).toBe('first-write')
        expect(database.sessionLaneGuardSnapshot(first)?.valid).toBe(true)
        expect(database.sessionLaneGuardSnapshot(first)?.ownWriteAdmissions).toBe(1)
        const loser = database.sessionLaneGuardSnapshot(second)
        expect(loser?.valid).toBe(false)
        expect(loser?.reason).toBe('competing_guard_admission')
        expect(database.laneAdmissionState(key).liveGuards).toBe(1)
        // Permanently invalid: barrier on loser never revives it and does not invalidate winner.
        expect(
          await database.runSessionLaneBarrier(
            second,
            ownerToken,
            GUARD_TEST_CUT,
            async () => GUARD_TEST_CUT,
            () => 'NO'
          )
        ).toBeNull()
        expect(database.sessionLaneGuardSnapshot(first)?.valid).toBe(true)
      } finally {
        database.closeSessionLaneGuard(gA)
        database.closeSessionLaneGuard(gB)
      }
    }
  })

  it('drains a truly in-flight prior foreign ticket and a second queued prior foreign ticket before guard barrier admitSync', async () => {
    const database = rig.host.deps.journalDatabase
    const key = `two-prior-foreign-${randomUUID()}`
    const ownerToken = 'two-prior-owner'
    let release1!: () => void
    let release2!: () => void
    const gate1 = new Promise<void>((resolve) => {
      release1 = resolve
    })
    const gate2 = new Promise<void>((resolve) => {
      release2 = resolve
    })
    const prior1 = database.serialize(key, () => gate1)
    const prior2 = database.serialize(key, () => gate2)
    // Guard created AFTER both prior foreign tickets were enqueued (startNextTicket = 3).
    const guard = database.beginSessionLaneGuard(key, ownerToken)
    try {
      expect(database.sessionLaneGuardSnapshot(guard)?.valid).toBe(true)
      expect(database.laneAdmissionState(key).pending).toBe(2)
      let admitRan = false
      const barrier = database.runSessionLaneBarrier(
        guard,
        ownerToken,
        GUARD_TEST_CUT,
        async () => GUARD_TEST_CUT,
        () => {
          admitRan = true
          return 'DRAINED_TWO_OK'
        }
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(admitRan).toBe(false)

      // Release only in-flight prior1: queued prior2 now runs and still blocks barrier.
      release1()
      await prior1
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(admitRan).toBe(false)
      expect(database.laneAdmissionState(key).activeTicket).toBe(2)

      // Release prior2: only now can barrier run with prior tickets completed.
      release2()
      await prior2
      expect(await barrier).toBe('DRAINED_TWO_OK')
      expect(admitRan).toBe(true)
      const after = database.laneAdmissionState(key)
      expect(after.pending).toBe(0)
      expect(after.activeTicket).toBe(0)
      expect(after.completedTicket).toBe(3)
      expect(after.nextTicket).toBe(4)
    } finally {
      release1()
      release2()
      await Promise.allSettled([prior1, prior2])
      database.closeSessionLaneGuard(guard)
    }
  }, 20_000)

  it('refuses barrier when foreign admission enqueues during readCut, when expectedCut differs, or when readCut rejects', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'mid-readcut-owner'

    // 1. Foreign admission enqueued synchronously during readCut await (not awaited inside readCut -> no lane self-deadlock).
    const key1 = `mid-readcut-foreign-${randomUUID()}`
    const g1 = database.beginSessionLaneGuard(key1, ownerToken)
    let foreignP: Promise<string> | undefined
    let admit1 = false
    try {
      const out = await database.runSessionLaneBarrier(
        g1,
        ownerToken,
        GUARD_TEST_CUT,
        async () => {
          foreignP = database.serialize(key1, async () => 'foreign-later')
          return GUARD_TEST_CUT
        },
        () => {
          admit1 = true
          return 'NO'
        }
      )
      expect(out).toBeNull()
      expect(admit1).toBe(false)
      expect(database.sessionLaneGuardSnapshot(g1)?.valid).toBe(false)
      expect(await foreignP).toBe('foreign-later')
    } finally {
      database.closeSessionLaneGuard(g1)
    }

    // 2. expectedCut mismatch refuses without invalidating or admitting.
    const key2 = `expected-cut-mismatch-${randomUUID()}`
    const g2 = database.beginSessionLaneGuard(key2, ownerToken)
    try {
      let admit2 = false
      expect(
        await database.runSessionLaneBarrier(
          g2,
          ownerToken,
          { ...GUARD_TEST_CUT, publicSequence: GUARD_TEST_CUT.publicSequence + 1 },
          async () => GUARD_TEST_CUT,
          () => {
            admit2 = true
            return 'NO'
          }
        )
      ).toBeNull()
      expect(admit2).toBe(false)
      expect(database.sessionLaneGuardSnapshot(g2)?.valid).toBe(true)

      // 3. readCut rejection resolves null (never rejects) and never admits.
      let admit3 = false
      expect(
        await database.runSessionLaneBarrier(
          g2,
          ownerToken,
          GUARD_TEST_CUT,
          async () => {
            throw new Error('reader cut unavailable')
          },
          () => {
            admit3 = true
            return 'NO'
          }
        )
      ).toBeNull()
      expect(admit3).toBe(false)
    } finally {
      database.closeSessionLaneGuard(g2)
    }
  }, 20_000)

  it('invalidates lane guards and advances effectsGeneration on database.effects at entry and settle, including mid-barrier', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'effects-owner'
    const effect = [
      {
        kind: 'queue-delete' as const,
        sessionId: 'nonexistent-chat-for-effect-test',
        messageIds: ['missing-msg']
      }
    ]

    const key1 = `effects-entry-${randomUUID()}`
    const g1 = database.beginSessionLaneGuard(key1, ownerToken)
    try {
      const genBefore = database.laneAdmissionState(key1).effectsGeneration
      const running = database.effects(effect).catch(() => undefined)
      // Entry hook runs synchronously before writer.effects settles.
      expect(database.sessionLaneGuardSnapshot(g1)?.valid).toBe(false)
      expect(database.sessionLaneGuardSnapshot(g1)?.reason).toBe('direct_effects')
      await running
      const after = database.laneAdmissionState(key1)
      expect(after.effectsInFlight).toBe(0)
      expect(after.effectsGeneration).toBeGreaterThan(genBefore)
      expect(
        await database.runSessionLaneBarrier(
          g1,
          ownerToken,
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          () => 'NO'
        )
      ).toBeNull()
    } finally {
      database.closeSessionLaneGuard(g1)
    }

    const key2 = `effects-mid-barrier-${randomUUID()}`
    const g2 = database.beginSessionLaneGuard(key2, ownerToken)
    try {
      let admitRan = false
      expect(
        await database.runSessionLaneBarrier(
          g2,
          ownerToken,
          GUARD_TEST_CUT,
          async () => {
            await database.effects(effect).catch(() => undefined)
            return GUARD_TEST_CUT
          },
          () => {
            admitRan = true
            return 'NO'
          }
        )
      ).toBeNull()
      expect(admitRan).toBe(false)
      expect(database.sessionLaneGuardSnapshot(g2)?.valid).toBe(false)
      expect(database.laneAdmissionState(key2).effectsInFlight).toBe(0)
    } finally {
      database.closeSessionLaneGuard(g2)
    }
  }, 20_000)

  it('caps live guards at 16, keeps invalid guards out of the live set, and closes idempotently without touching others', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'cap-guards-owner'
    const key = `guard-capacity-${randomUUID()}`
    const guards: JournalSqlLaneGuard[] = []
    try {
      for (let i = 0; i < 16; i += 1) guards.push(database.beginSessionLaneGuard(key, ownerToken))
      expect(guards.every((g) => database.sessionLaneGuardSnapshot(g)?.valid === true)).toBe(true)
      expect(database.laneAdmissionState(key).liveGuards).toBe(16)
      expect(database.laneAdmissionState(key).nextTicket).toBe(1)

      const overflow = database.beginSessionLaneGuard(key, ownerToken)
      guards.push(overflow)
      expect(database.sessionLaneGuardSnapshot(overflow)).toMatchObject({
        valid: false,
        closed: false,
        reason: 'guard_capacity'
      })
      expect(database.laneAdmissionState(key).liveGuards).toBe(16)

      // Dead guard barrier is a pure no-op: touches zero lane tickets and invalidates zero live guards.
      expect(
        await database.runSessionLaneBarrier(
          overflow,
          ownerToken,
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          () => 'NO'
        )
      ).toBeNull()
      expect(database.laneAdmissionState(key).nextTicket).toBe(1)
      expect(database.laneAdmissionState(key).liveGuards).toBe(16)
      const firstSixteenValid = guards
        .slice(0, 16)
        .every((g) => database.sessionLaneGuardSnapshot(g)?.valid === true)
      expect(firstSixteenValid).toBe(true)

      // Idempotent close of invalid handle: WeakMap entry removed so snapshot is null, never revives.
      database.closeSessionLaneGuard(overflow)
      database.closeSessionLaneGuard(overflow)
      expect(database.sessionLaneGuardSnapshot(overflow)).toBeNull()
      expect(database.laneAdmissionState(key).liveGuards).toBe(16)

      // Closing one valid guard frees exactly one slot without invalidating the other 15.
      database.closeSessionLaneGuard(guards[0]!)
      expect(database.sessionLaneGuardSnapshot(guards[0]!)).toBeNull()
      expect(database.laneAdmissionState(key).liveGuards).toBe(15)
      const replacement = database.beginSessionLaneGuard(key, ownerToken)
      guards.push(replacement)
      expect(database.sessionLaneGuardSnapshot(replacement)?.valid).toBe(true)
      expect(database.laneAdmissionState(key).liveGuards).toBe(16)
      const remainingValid = guards
        .slice(1, 16)
        .every((g) => database.sessionLaneGuardSnapshot(g)?.valid === true)
      expect(remainingValid).toBe(true)
    } finally {
      for (const g of guards) database.closeSessionLaneGuard(g)
    }
    // Once every guard is closed and no work pending, idle lane entry is reclaimed from the map.
    expect(database.laneAdmissionState(key)).toMatchObject({
      liveGuards: 0,
      pending: 0,
      activeTicket: 0,
      nextTicket: 1
    })
  })

  it('reclaims idle entries, never reuses guard/entry identity (no ABA), and survives repeated distinct session churn', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'aba-owner'
    const key = `aba-key-${randomUUID()}`

    const g1 = database.beginSessionLaneGuard(key, ownerToken)
    database.invalidateSessionLaneGuard(g1, 'test_invalidate')
    // Invalidation with zero open guards and zero pending work reclaims the map entry immediately.
    expect(database.laneAdmissionState(key).nextTicket).toBe(1)

    const g2 = database.beginSessionLaneGuard(key, ownerToken)
    try {
      expect(database.sessionLaneGuardSnapshot(g2)?.valid).toBe(true)
      // Old g1 barrier returns null via its own dead state without touching G2's fresh entry.
      expect(
        await database.runSessionLaneBarrier(
          g1,
          ownerToken,
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          () => 'G1'
        )
      ).toBeNull()
      expect(database.sessionLaneGuardSnapshot(g2)?.valid).toBe(true)
      // G2 barrier succeeds on fresh entry even though g1 once used the same string key.
      expect(
        await database.runSessionLaneBarrier(
          g2,
          ownerToken,
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          (cut) => cut
        )
      ).toEqual(GUARD_TEST_CUT)
      // Closed g1 handle can never be revived by repeated close/invalidate.
      database.closeSessionLaneGuard(g1)
      database.invalidateSessionLaneGuard(g1, 'late_reason')
      expect(database.sessionLaneGuardSnapshot(g1)).toBeNull()
    } finally {
      database.closeSessionLaneGuard(g1)
      database.closeSessionLaneGuard(g2)
    }
    expect(database.laneAdmissionState(key)).toMatchObject({
      liveGuards: 0,
      nextTicket: 1,
      pending: 0
    })

    // Repeated distinct session churn leaves zero retained live guards or tracked lane tickets behind.
    for (let i = 0; i < 250; i += 1) {
      const churnKey = `churn-${i}-${randomUUID()}`
      const g = database.beginSessionLaneGuard(churnKey, ownerToken)
      expect(database.sessionLaneGuardSnapshot(g)?.valid).toBe(true)
      database.closeSessionLaneGuard(g)
      expect(database.laneAdmissionState(churnKey)).toMatchObject({
        liveGuards: 0,
        nextTicket: 1,
        pending: 0
      })
    }
  })

  it('bounds tracked session lane map while never refusing or throwing ordinary unbound work at map capacity', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'map-cap-owner'
    const tag = randomUUID()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const cap = JOURNAL_SQL_MAX_TRACKED_SESSION_LANES
    const held: Promise<unknown>[] = []
    const overflowKey = `map-cap-overflow-${tag}`
    let overflowGuard: JournalSqlLaneGuard | undefined
    try {
      for (let i = 0; i < cap; i += 1) {
        held.push(database.serialize(`map-cap-busy-${i}-${tag}`, () => gate))
      }
      // Map now holds `cap` busy entries; an ordinary unbound serialize on a new session still runs unchanged.
      const ordinary = await database.serialize(overflowKey, async () => 'untracked-ordinary-ok')
      expect(ordinary).toBe('untracked-ordinary-ok')

      // Guard tracking on that untracked lane fails closed without throwing or disturbing busy lanes.
      overflowGuard = database.beginSessionLaneGuard(overflowKey, ownerToken)
      expect(database.sessionLaneGuardSnapshot(overflowGuard)).toMatchObject({
        valid: false,
        reason: 'lane_map_capacity'
      })
      let admitRan = false
      expect(
        await database.runSessionLaneBarrier(
          overflowGuard,
          ownerToken,
          GUARD_TEST_CUT,
          async () => GUARD_TEST_CUT,
          () => {
            admitRan = true
            return 'NO'
          }
        )
      ).toBeNull()
      expect(admitRan).toBe(false)
      const admissionTagged = await database.serialize(
        overflowKey,
        async () => 'admission-tagged-untracked-callback-ran',
        { guard: overflowGuard, ownerToken, kind: 'write' }
      )
      expect(admissionTagged).toBe('admission-tagged-untracked-callback-ran')
      expect(database.laneAdmissionState(overflowKey).pending).toBe(0)
    } finally {
      release()
      await Promise.all(held)
      if (overflowGuard) database.closeSessionLaneGuard(overflowGuard)
    }

    // After busy lanes drain and reclaim their entries, a fresh guard on overflowKey is admitted again.
    const fresh = database.beginSessionLaneGuard(overflowKey, ownerToken)
    try {
      expect(database.sessionLaneGuardSnapshot(fresh)?.valid).toBe(true)
    } finally {
      database.closeSessionLaneGuard(fresh)
    }
  }, 30_000)

  it('enforces synchronous admitSync contract: thenable return rejects with bounded cleanup, invalidates guard and leaves lane usable', async () => {
    const database = rig.host.deps.journalDatabase
    const key = `async-admit-sync-${randomUUID()}`
    const ownerToken = 'sync-contract-owner'
    const guard = database.beginSessionLaneGuard(key, ownerToken)
    try {
      let ranSync = false
      const barrierP = database.runSessionLaneBarrier(
        guard,
        ownerToken,
        GUARD_TEST_CUT,
        async () => GUARD_TEST_CUT,
        () => {
          ranSync = true
          return Promise.resolve('async-provider-admission-must-not-be-accepted')
        }
      )
      await expect(
        bounded(barrierP, 3000, 'resolving thenable admitSync rejected promptly')
      ).rejects.toThrow('admitSync must return synchronously')
      expect(ranSync).toBe(true)
      const snap = database.sessionLaneGuardSnapshot(guard)
      expect(snap?.valid).toBe(false)
      expect(snap?.reason).toBe('async_admit_sync_returned')
      const after = database.laneAdmissionState(key)
      expect(after.pending).toBe(0)
      expect(after.activeTicket).toBe(0)
      const afterAsync = await bounded(
        database.serialize(key, async () => 'ordinary-after-async-reject'),
        3000,
        'ordinary after'
      )
      expect(afterAsync).toBe('ordinary-after-async-reject')
      expect(
        await bounded(
          database.runSessionLaneBarrier(
            guard,
            ownerToken,
            GUARD_TEST_CUT,
            async () => GUARD_TEST_CUT,
            () => 'NO'
          ),
          3000,
          'dead guard barrier stays null'
        )
      ).toBeNull()
    } finally {
      database.closeSessionLaneGuard(guard)
    }
    expect(database.laneAdmissionState(key)).toMatchObject({
      pending: 0,
      liveGuards: 0,
      activeTicket: 0
    })
  }, 20_000)

  it('observes immediate and delayed rejecting Promise returns from admitSync without unhandled rejection or lane hold', async () => {
    const database = rig.host.deps.journalDatabase
    const ownerToken = 'reject-hygiene-owner'
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const guards: JournalSqlLaneGuard[] = []
    try {
      // Case A: immediately rejected Promise returned by admitSync, created inside callback in same tick.
      const keyA = `async-reject-immediate-${randomUUID()}`
      const guardA = database.beginSessionLaneGuard(keyA, ownerToken)
      guards.push(guardA)
      const barrierA = database.runSessionLaneBarrier(
        guardA,
        ownerToken,
        GUARD_TEST_CUT,
        async () => GUARD_TEST_CUT,
        () => Promise.reject(new Error('immediate forbidden async failure'))
      )
      await expect(
        bounded(barrierA, 3000, 'immediate rejecting Promise rejected with contract error')
      ).rejects.toThrow('admitSync must return synchronously')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(unhandled).toEqual([])
      expect(database.sessionLaneGuardSnapshot(guardA)).toMatchObject({
        valid: false,
        reason: 'async_admit_sync_returned'
      })
      expect(database.laneAdmissionState(keyA)).toMatchObject({ pending: 0, activeTicket: 0 })
      const laneAWork = await bounded(
        database.serialize(keyA, async () => 'lane-A-usable'),
        3000,
        'lane A after'
      )
      expect(laneAWork).toBe('lane-A-usable')

      // Case B: async admitSync rejects LATER after a gate that stays closed while barrier rejects.
      const keyB = `async-reject-delayed-${randomUUID()}`
      const guardB = database.beginSessionLaneGuard(keyB, ownerToken)
      guards.push(guardB)
      let releaseGate!: () => void
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve
      })
      let forbiddenTask: Promise<never> | undefined
      const barrierB = database.runSessionLaneBarrier(
        guardB,
        ownerToken,
        GUARD_TEST_CUT,
        async () => GUARD_TEST_CUT,
        () => {
          forbiddenTask = (async () => {
            await gate
            throw new Error('delayed forbidden async failure after barrier settled')
          })()
          return forbiddenTask
        }
      )
      // Barrier rejects with contract error while forbiddenTask is still unresolved behind gate.
      await expect(
        bounded(barrierB, 3000, 'pending Promise rejected without waiting for forbidden task')
      ).rejects.toThrow('admitSync must return synchronously')
      expect(database.laneAdmissionState(keyB)).toMatchObject({ pending: 0, activeTicket: 0 })
      expect(database.sessionLaneGuardSnapshot(guardB)).toMatchObject({
        valid: false,
        reason: 'async_admit_sync_returned'
      })
      // Subsequent ordinary lane work runs before forbidden task is released.
      const laneBWork = await bounded(
        database.serialize(keyB, async () => 'lane-B-usable'),
        3000,
        'lane B before gate'
      )
      expect(laneBWork).toBe('lane-B-usable')

      releaseGate()
      await bounded(
        forbiddenTask!.catch(() => 'forbidden rejection observed by test too'),
        3000,
        'task settled'
      )
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(unhandled).toEqual([])
    } finally {
      for (const g of guards) database.closeSessionLaneGuard(g)
      process.removeListener('unhandledRejection', onUnhandled)
    }
  }, 20_000)

  it('rejects immediately on an unresolved admitSync Promise without holding the lane for subsequent ordinary work', async () => {
    const database = rig.host.deps.journalDatabase
    const key = `async-never-settles-${randomUUID()}`
    const ownerToken = 'never-settles-owner'
    const guard = database.beginSessionLaneGuard(key, ownerToken)
    try {
      // Never-settling Promise has no timers or handles; barrier must reject without awaiting it.
      const neverPromise = new Promise<string>(() => undefined)
      const barrierP = database.runSessionLaneBarrier(
        guard,
        ownerToken,
        GUARD_TEST_CUT,
        async () => GUARD_TEST_CUT,
        () => neverPromise
      )
      await expect(
        bounded(barrierP, 2000, 'barrier rejects immediately on never-settling admitSync Promise')
      ).rejects.toThrow('admitSync must return synchronously')
      expect(database.sessionLaneGuardSnapshot(guard)).toMatchObject({
        valid: false,
        reason: 'async_admit_sync_returned'
      })
      // Subsequent ordinary lane work proceeds without awaiting neverPromise.
      const ordinaryAfter = await bounded(
        database.serialize(key, async () => 'ordinary-after-never'),
        2000,
        'ordinary after never'
      )
      expect(ordinaryAfter).toBe('ordinary-after-never')
      const after = database.laneAdmissionState(key)
      expect(after).toMatchObject({ pending: 0, activeTicket: 0 })
    } finally {
      database.closeSessionLaneGuard(guard)
    }
    expect(database.laneAdmissionState(key)).toMatchObject({
      pending: 0,
      liveGuards: 0,
      activeTicket: 0
    })
  }, 20_000)

  it('preserves ordinary unbound serialization result, rejection and ordering under guard close and rejection', async () => {
    const database = rig.host.deps.journalDatabase
    const key = `ordinary-preservation-${randomUUID()}`
    const ownerToken = 'ordinary-owner'
    const guard = database.beginSessionLaneGuard(key, ownerToken)
    try {
      // Guard open: ordinary unbound work runs and invalidates guard without altering result.
      const val = await database.serialize(key, async () => ({ ok: 1 }))
      expect(val).toEqual({ ok: 1 })
      expect(database.sessionLaneGuardSnapshot(guard)?.valid).toBe(false)

      // Guard closed mid-pending ordinary work: pending ordinary work still resolves cleanly.
      const guard2 = database.beginSessionLaneGuard(key, ownerToken)
      let releaseWork!: () => void
      const workGate = new Promise<void>((resolve) => {
        releaseWork = resolve
      })
      const ordinaryP = database.serialize(key, async () => {
        await workGate
        return 'ordinary-drained'
      })
      database.closeSessionLaneGuard(guard2)
      database.closeSessionLaneGuard(guard2)
      releaseWork()
      expect(await ordinaryP).toBe('ordinary-drained')
      expect(database.laneAdmissionState(key).pending).toBe(0)

      // Ordinary rejection propagates exact error object and subsequent work runs in order.
      const expectedErr = new Error('exact ordinary error instance')
      const failing = database.serialize(key, async () => {
        throw expectedErr
      })
      await expect(failing).rejects.toBe(expectedErr)
      expect(await database.serialize(key, async () => 'after-error')).toBe('after-error')
      expect(database.laneAdmissionState(key)).toMatchObject({ pending: 0, activeTicket: 0 })
    } finally {
      database.closeSessionLaneGuard(guard)
    }
  }, 20_000)

  it('preserves real-worker listener publication across unguarded writes while invalidating their guard and admitting a fresh guard barrier', async () => {
    // Real worker commits with no writer mocks: phase 1 unguarded append before guard, phase 2 explicit
    // guard invalidation by a second unguarded append (listener still notified), phase 3 fresh guard barrier.
    const base = rig.session()?.journal
    if (!base) throw new Error('expected host journal')
    const database = rig.host.deps.journalDatabase
    const j = await SqlAgentSessionJournal.open({
      database,
      identity: { ...base.identity, sessionId: `listener-real-${randomUUID()}` }
    })
    const guards: JournalSqlLaneGuard[] = []
    const appendReal = (tag: string) =>
      j.appendItem(
        { provider: 'orca', clientMessageId: `${tag}-${randomUUID()}` },
        {
          kind: 'message',
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text: tag }]
        },
        { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
        undefined
      )
    try {
      const seen: number[] = []
      const unobserve = j.observeCommits((commit) => seen.push(commit.cursor.sequence))
      try {
        // Phase 1: ordinary unbound write before any guard exists -> listener notified once.
        await appendReal('listener-phase1-unguarded')
        expect(seen).toHaveLength(1)
        expect(j.cursor().sequence).toBe(seen[0])
        const afterPhase1Expected = {
          physicalEpoch: j.physicalCursor().epoch,
          physicalSequence: j.physicalCursor().sequence,
          publicEpoch: j.cursor().epoch,
          publicSequence: j.cursor().sequence
        }

        // Phase 2: guard A created, then unguarded write -> guard A invalidated, listener notified again.
        const guardA = j.beginLaneGuard()
        guards.push(guardA)
        expect(j.laneGuardSnapshot(guardA)?.valid).toBe(true)
        await appendReal('listener-phase2-unguarded')
        expect(seen).toHaveLength(2)
        expect(j.laneGuardSnapshot(guardA)?.valid).toBe(false)
        expect(j.laneGuardSnapshot(guardA)?.reason).toBe('unclassified_admission')
        const sameCut = async () => afterPhase1Expected
        expect(
          await bounded(
            j.runLaneBarrier(guardA, afterPhase1Expected, sameCut, () => 'NO'),
            3000,
            'invalidated guard A barrier returns null'
          )
        ).toBeNull()
        j.closeLaneGuard(guardA)

        // Phase 3: fresh guard B created AFTER all unguarded writes -> clean classified barrier succeeds.
        const guardB = j.beginLaneGuard()
        guards.push(guardB)
        expect(j.laneGuardSnapshot(guardB)?.valid).toBe(true)
        const expectedCut = {
          physicalEpoch: j.physicalCursor().epoch,
          physicalSequence: j.physicalCursor().sequence,
          publicEpoch: j.cursor().epoch,
          publicSequence: j.cursor().sequence
        }
        const readCut = async () => {
          const phys = await j.reads.physicalCursor()
          return {
            physicalEpoch: phys.epoch,
            physicalSequence: phys.sequence,
            publicEpoch: j.cursor().epoch,
            publicSequence: j.cursor().sequence
          }
        }
        expect(
          await bounded(
            j.runLaneBarrier(guardB, expectedCut, readCut, () => 'SYNC_BARRIER_PASS'),
            3000,
            'fresh guard B barrier succeeds'
          )
        ).toBe('SYNC_BARRIER_PASS')
        expect(j.laneGuardSnapshot(guardB)?.valid).toBe(true)
      } finally {
        unobserve()
      }
    } finally {
      for (const g of guards) j.closeLaneGuard(g)
      await j.close().catch(() => undefined)
    }
  }, 20_000)
})
