import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { coordinatorQuestionDigest } from '../../../shared/orchestration/questions/coordinator-question-authority'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalQuestionItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './database/journal-domain-migrations'
import { runJournalTransaction } from './database/journal-database'
import { JournalSqlBatch } from './journal-sql-batch'
import { JournalSqlCommand } from './journal-sql-command'
import {
  applyJournalWriterEffect,
  type JournalWriterEffect,
  type JournalWriterEffectResult
} from './journal-writer-effects'
import type { JournalWriterCommit } from './journal-writer-changes'
import {
  journalQuestionRecordDigest,
  restartJournalQuestionAuthority
} from './journal-question-authority'
import {
  journalQuestionGrantSchema,
  type JournalDelegatedQuestionAnswer,
  type JournalQuestionGrant
} from './journal-question-authority-contract'
import type { JournalWriterCommand } from './journal-writer-command'
import { CommandReceiptExistsError } from './writing/command-receipt-transaction'
import { readCommandReceipt } from './writing/command-receipt-table'
import { openJournalSqlWorkerDatabase } from './journal-sql-worker-writes'

const TEST_NOW = 1_800_000_000_000
const databases: Database.Database[] = []
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(TEST_NOW)
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) {
    db.close()
  }
})

async function fixture() {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  // Test-only external reconciliation; production deliberately has no unblock/bind operation.
  runJournalTransaction(db, () => {
    restartJournalQuestionAuthority(db)
    db.prepare('UPDATE journal_question_authority_state SET installation_id=?').run(
      'installation-1'
    )
    db.exec("INSERT INTO journal_question_authority_scopes VALUES('chief',0,0),('drop-box',0,0)")
  })
  const coordinator = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId: 'chief-home-1' })
  )
  const targetRecord = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId: 'drop-box-home-1' })
  )
  for (const record of [coordinator, targetRecord]) {
    db.prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(
      record.sessionId,
      JSON.stringify(encodeAgentSessionRecord(record))
    )
  }
  const target = { sessionId: targetRecord.sessionId, epoch: 'epoch-1', ownerToken: 'owner' }
  db.prepare(`INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
    VALUES('workspace-1',?,?,0,7)`).run(target.sessionId, target.epoch)
  const batch = new JournalSqlBatch(db)
  const executor = new JournalSqlCommand(db, '/tmp')
  const body: AgentJournalQuestionItem = {
    kind: 'question',
    question: 'Which layout?',
    options: [
      { id: 'table', label: 'Table' },
      { id: 'bullets', label: 'Bullets' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
  const identity = { provider: 'orca', clientMessageId: 'layout-question' } as const
  const itemId = agentJournalItemKey(identity)
  const seed = await batch.run(
    [
      {
        target,
        operation: {
          kind: 'item',
          identity,
          body,
          options: { fence: 7, turnScope: { kind: 'thread' } }
        }
      } satisfies JournalWriterCommand
    ],
    (command) => executor.apply(command, 100)
  )
  expect(seed.outcomes[0]?.committed).toBe(true)
  const grant: JournalQuestionGrant = {
    grantId: 'grant-1',
    installationId: 'installation-1',
    writerGeneration: 1,
    coordinator: {
      botId: 'chief',
      chatId: coordinator.sessionId,
      sessionId: coordinator.sessionId,
      fence: 7,
      scopeGeneration: 0,
      recordDigest: journalQuestionRecordDigest(coordinator)
    },
    target: {
      botId: 'drop-box',
      chatId: targetRecord.sessionId,
      sessionId: targetRecord.sessionId,
      fence: 7,
      scopeGeneration: 0,
      recordDigest: journalQuestionRecordDigest(targetRecord)
    },
    epoch: target.epoch,
    itemId,
    revision: 1,
    questionDigest: coordinatorQuestionDigest(body),
    allowedSubsets: [{ questionId: 'q1', optionIds: ['table'] }],
    ownerReview: { callerKey: 'owner-person', reviewedAt: 100 },
    expiresAt: 1000,
    taskId: null,
    dispatchId: null
  }
  const authority: JournalDelegatedQuestionAnswer = {
    grantId: grant.grantId,
    generation: 0,
    installationId: grant.installationId,
    coordinator: grant.coordinator,
    target: grant.target,
    operationId: '1796667400000-00000000000000000000000000000001'
  }
  const answer: JournalWriterCommand = {
    target,
    savedAt: 100,
    operation: {
      kind: 'prompt-mutate',
      delegated: authority,
      input: {
        itemId,
        expectedRevision: 1,
        kind: 'question',
        options: { fence: 7, turnScope: { kind: 'thread' } },
        resolution: {
          state: 'resolved',
          selectedOptionId: 'table',
          answers: [{ questionId: 'q1', optionIds: ['table'] }],
          resolvedBy: null,
          resolvedAt: null
        }
      }
    }
  }
  const effect = (
    operation: Extract<JournalWriterEffect, { kind: 'question-authority' }>['operation']
  ): JournalWriterEffect => ({ kind: 'question-authority', operation })
  const run = (commands: readonly (JournalWriterCommand | JournalWriterEffect)[], now = TEST_NOW) =>
    batch.run<
      JournalWriterCommand | JournalWriterEffect,
      JournalWriterCommit | JournalWriterEffectResult
    >(commands, (command) =>
      'target' in command
        ? executor.apply(command, now)
        : applyJournalWriterEffect(db, '/tmp', command)
    )
  const issued = await run([
    effect({
      kind: 'issue',
      grant: {
        ...grant,
        expiresAt: TEST_NOW + 60_000,
        ownerReview: { ...grant.ownerReview, reviewedAt: TEST_NOW }
      }
    })
  ])
  expect(issued.outcomes[0]?.committed).toBe(true)
  const revision = () =>
    Number(db.prepare('SELECT revision FROM journal_items WHERE item_id=?').get(itemId)?.revision)
  const uses = () => Number(db.prepare('SELECT count(*) AS n FROM journal_question_uses').get()?.n)
  const receipts = () =>
    Number(db.prepare('SELECT count(*) AS n FROM agent_session_command_receipts').get()?.n)
  return { db, run, answer, authority, grant, effect, revision, uses, receipts, executor }
}

it('orders revoke before acceptance and acceptance before revoke on the real writer', async () => {
  const before = await fixture()
  const rejected = await before.run([
    before.effect({ kind: 'revoke', grantId: 'grant-1', expectedGeneration: 0 }),
    before.answer
  ])
  expect(rejected.outcomes.map((outcome) => outcome.committed)).toEqual([true, false])
  expect(before.revision()).toBe(1)
  expect(before.uses()).toBe(0)
  expect(before.receipts()).toBe(0)

  const after = await fixture()
  const accepted = await after.run([
    after.answer,
    after.effect({ kind: 'revoke', grantId: 'grant-1', expectedGeneration: 0 })
  ])
  expect(accepted.outcomes.map((outcome) => outcome.committed)).toEqual([true, true])
  expect(after.revision()).toBe(2)
  expect(after.uses()).toBe(1)
  expect(after.receipts()).toBe(1)
})

it('checks revoke at the writer position after a held admission boundary', async () => {
  const rig = await fixture()
  let release: () => void = () => {
    throw new Error('barrier not reached')
  }
  let entered: () => void = () => undefined
  const reached = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const writer = new JournalSqlBatch(rig.db, {
    beforeWrite: async () => {
      entered()
      await gate
    },
    afterCommit: () => undefined
  })
  const commands: (JournalWriterCommand | JournalWriterEffect)[] = [rig.answer]
  const pending = writer.run<
    JournalWriterCommand | JournalWriterEffect,
    JournalWriterCommit | JournalWriterEffectResult
  >(commands, (command) =>
    'target' in command
      ? rig.executor.apply(command, TEST_NOW)
      : applyJournalWriterEffect(rig.db, '/tmp', command)
  )
  await reached
  expect(rig.db.isTransaction).toBe(false)
  expect(rig.db.prepare('SELECT revoked FROM journal_question_grants').get()?.revoked).toBe(0)
  expect(
    (await rig.run([rig.effect({ kind: 'revoke', grantId: 'grant-1', expectedGeneration: 0 })]))
      .outcomes[0]?.committed
  ).toBe(true)
  release()
  expect((await pending).outcomes.map((outcome) => outcome.committed)).toEqual([false])
  expect(rig.revision()).toBe(1)
  expect(rig.receipts()).toBe(0)
})

it('replays a lost accepted response after settlement, revoke, expiry and writer restart', async () => {
  const rig = await fixture()
  await rig.run([rig.answer])
  await rig.run([rig.effect({ kind: 'revoke', grantId: 'grant-1', expectedGeneration: 0 })])
  runJournalTransaction(rig.db, () => restartJournalQuestionAuthority(rig.db))
  const result = await rig.run([rig.answer], TEST_NOW + 120_000)
  const outcome = result.outcomes[0]!
  expect(outcome.committed).toBe(false)
  if (outcome.committed) {
    throw new Error('expected the existing receipt replay signal')
  }
  expect(outcome.error).toBeInstanceOf(CommandReceiptExistsError)
  if (!(outcome.error instanceof CommandReceiptExistsError)) {
    throw outcome.error
  }
  expect(outcome.error.result.reason).toBe('duplicate')
  expect(outcome.error.result.existing).toMatchObject({
    verdict: 'readable',
    receipt: {
      status: 'accepted',
      result: { kind: 'prompt-answer', revision: 2 }
    }
  })
  expect(rig.revision()).toBe(2)
  expect(rig.uses()).toBe(1)
  expect(rig.receipts()).toBe(1)
})

it('rejects changed fingerprints and a different coordinator before replay', async () => {
  const rig = await fixture()
  await rig.run([rig.answer])
  if (rig.answer.operation.kind !== 'prompt-mutate') {
    throw new Error('fixture prompt')
  }
  const changed: JournalWriterCommand = {
    ...rig.answer,
    operation: {
      ...rig.answer.operation,
      input: {
        ...rig.answer.operation.input,
        resolution: {
          ...rig.answer.operation.input.resolution,
          selectedOptionId: 'bullets',
          answers: [{ questionId: 'q1', optionIds: ['bullets'] }]
        }
      }
    }
  }
  const conflict = (await rig.run([changed])).outcomes[0]!
  expect(conflict.committed).toBe(false)
  if (conflict.committed) {
    throw new Error('expected conflict')
  }
  expect(conflict.error).toBeInstanceOf(CommandReceiptExistsError)
  if (!(conflict.error instanceof CommandReceiptExistsError)) {
    throw conflict.error
  }
  expect(conflict.error.result.reason).toBe('conflict')
  const stranger: JournalWriterCommand = {
    ...rig.answer,
    operation: {
      ...rig.answer.operation,
      delegated: {
        ...rig.authority,
        coordinator: { ...rig.authority.coordinator, botId: 'other-bot' }
      }
    }
  }
  expect((await rig.run([stranger])).outcomes[0]?.committed).toBe(false)
  expect(rig.receipts()).toBe(1)
})

it('rolls back prompt and receipt when accepted-use insertion fails', async () => {
  const rig = await fixture()
  rig.db.exec(`CREATE TRIGGER fail_question_use BEFORE INSERT ON journal_question_uses
    BEGIN SELECT RAISE(ABORT,'forced use failure'); END`)
  expect((await rig.run([rig.answer])).outcomes[0]?.committed).toBe(false)
  expect(rig.revision()).toBe(1)
  expect(rig.uses()).toBe(0)
  expect(rig.receipts()).toBe(0)
  expect(readCommandReceipt(rig.db, { kind: 'global' }, rig.authority.operationId)).toEqual({
    verdict: 'absent'
  })
})

it('revokes unused grants in the session mutation transaction and leaves them intact on rollback', async () => {
  const rig = await fixture()
  const mutation: JournalWriterEffect = {
    kind: 'store',
    mutation: {
      input: {
        kind: 'record',
        sessionId: rig.grant.coordinator.sessionId,
        command: { kind: 'name', name: 'Renamed Home', now: 250 }
      }
    }
  }
  // A display name leaves scope intact.
  expect((await rig.run([mutation])).outcomes[0]?.committed).toBe(true)
  expect(rig.db.prepare('SELECT revoked FROM journal_question_grants').get()?.revoked).toBe(0)
  const invalidate = rig.effect({
    kind: 'invalidate',
    scope: { kind: 'session', sessionId: rig.grant.coordinator.sessionId }
  })
  rig.db.exec('BEGIN IMMEDIATE')
  applyJournalWriterEffect(rig.db, '/tmp', invalidate)
  rig.db.exec('ROLLBACK')
  expect(rig.db.prepare('SELECT revoked FROM journal_question_grants').get()?.revoked).toBe(0)
  const sleep: JournalWriterEffect = {
    kind: 'store',
    mutation: {
      input: {
        kind: 'record',
        sessionId: rig.grant.coordinator.sessionId,
        command: { kind: 'sleep', now: 300, fence: 7 }
      }
    }
  }
  rig.db.exec(`CREATE TRIGGER fail_scope_invalidation BEFORE UPDATE ON journal_question_grants
    BEGIN SELECT RAISE(ABORT,'forced invalidation failure'); END`)
  expect((await rig.run([sleep])).outcomes[0]?.committed).toBe(false)
  expect(rig.db.prepare('SELECT revoked FROM journal_question_grants').get()?.revoked).toBe(0)
  expect(
    rig.db
      .prepare(
        "SELECT json_extract(record_json,'$.sleptAt') AS slept FROM agent_session_records WHERE session_id=?"
      )
      .get(rig.grant.coordinator.sessionId)?.slept
  ).toBe(null)
  rig.db.exec('DROP TRIGGER fail_scope_invalidation')
  expect((await rig.run([sleep])).outcomes[0]?.committed).toBe(true)
  expect(rig.db.prepare('SELECT revoked FROM journal_question_grants').get()?.revoked).toBe(1)
  expect((await rig.run([rig.answer])).outcomes[0]?.committed).toBe(false)
})

it('refuses changed turn attribution before accepting a delegated answer', async () => {
  const rig = await fixture()
  if (rig.answer.operation.kind !== 'prompt-mutate') {
    throw new Error('fixture prompt')
  }
  const changed: JournalWriterCommand = {
    ...rig.answer,
    operation: {
      ...rig.answer.operation,
      input: {
        ...rig.answer.operation.input,
        options: { fence: 7, turnScope: { kind: 'unknown' } }
      }
    }
  }
  expect((await rig.run([changed])).outcomes[0]?.committed).toBe(false)
  expect(rig.revision()).toBe(1)
  expect(rig.receipts()).toBe(0)
})

it('rejects stale writer-time expiry even with an earlier staged savedAt', async () => {
  const rig = await fixture()
  expect((await rig.run([rig.answer], TEST_NOW + 120_000)).outcomes[0]?.committed).toBe(false)
  expect(rig.revision()).toBe(1)
  expect(rig.receipts()).toBe(0)
})

it('refuses task-bound grant payloads and blocks both roles on bot invalidation', async () => {
  const rig = await fixture()
  const invalid: unknown = { ...rig.grant, grantId: 'task-grant', taskId: 'task-1' }
  expect(journalQuestionGrantSchema.safeParse(invalid).success).toBe(false)
  await rig.run([rig.effect({ kind: 'invalidate', scope: { kind: 'bot', botId: 'chief' } })])
  expect(
    rig.db
      .prepare(
        "SELECT generation,blocked FROM journal_question_authority_scopes WHERE bot_id='chief'"
      )
      .get()
  ).toEqual({ generation: 1, blocked: 1 })
  expect((await rig.run([rig.answer])).outcomes[0]?.committed).toBe(false)
  expect(rig.receipts()).toBe(0)
})

it('preserves additive storage across reopen and invalidates on actual writer startup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-question-writer-'))
  const filename = join(root, 'writer.db')
  let db: Database.Database | undefined
  try {
    db = new Database(filename)
    migrateJournalDomainSchema(db)
    db.exec("INSERT INTO journal_question_authority_scopes VALUES('chief',0,0)")
    db.close()
    db = undefined
    const opened = await openJournalSqlWorkerDatabase(filename, root)
    db = opened.db
    expect(opened.readOnly).toBe(false)
    expect(db.pragma('user_version', { simple: true })).toBe(2)
    expect(
      db
        .prepare('SELECT installation_id,writer_generation FROM journal_question_authority_state')
        .get()
    ).toEqual({ installation_id: null, writer_generation: 1 })
    expect(
      db.prepare('SELECT generation,blocked FROM journal_question_authority_scopes').get()
    ).toEqual({ generation: 1, blocked: 1 })
    db.close()
    db = undefined
    const reopened = await openJournalSqlWorkerDatabase(filename, root)
    db = reopened.db
    expect(
      db.prepare('SELECT writer_generation FROM journal_question_authority_state').get()
        ?.writer_generation
    ).toBe(2)
  } finally {
    db?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps production startup and absent external authority closed', async () => {
  const rig = await fixture()
  runJournalTransaction(rig.db, () => restartJournalQuestionAuthority(rig.db))
  expect(
    rig.db
      .prepare('SELECT installation_id,writer_generation FROM journal_question_authority_state')
      .get()
  ).toEqual({ installation_id: null, writer_generation: 2 })
  expect((await rig.run([rig.answer])).outcomes[0]?.committed).toBe(false)
  expect(rig.receipts()).toBe(0)
  const issue = rig.effect({ kind: 'issue', grant: rig.grant })
  expect((await rig.run([issue])).outcomes[0]?.committed).toBe(false)
})
