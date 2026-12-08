import { createHash } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isReadableAgentSessionStoreRecord } from '../../runtime/agent-session/records/agent-session-store-row-rules'
import {
  coordinatorQuestionDigest,
  normalizeOptionSubset
} from '../../../shared/orchestration/questions/coordinator-question-authority'
import { agentSessionPromptQuestions } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { journalDomainTimelineReads } from './journal-domain-timeline-reads'
import {
  journalQuestionGrantSchema,
  type JournalQuestionGrant,
  type JournalQuestionAuthorityEffect,
  type JournalQuestionAuthorityResult
} from './journal-question-authority-contract'

export function requireQuestionAuthorityTransaction(db: Database.Database): void {
  if (!db.isTransaction) {
    throw new Error('question authority requires the journal writer transaction')
  }
}

export function journalQuestionFingerprint(value: unknown): string {
  const canonical = (entry: unknown): unknown => {
    if (Array.isArray(entry)) {
      return entry.map(canonical)
    }
    if (entry && typeof entry === 'object') {
      return Object.fromEntries(
        Object.entries(entry)
          .filter(([, child]) => child !== undefined)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, child]) => [key, canonical(child)])
      )
    }
    return entry
  }
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex')
}

export function journalQuestionRecordDigest(record: AgentSessionRecord): string {
  return journalQuestionFingerprint({
    sessionId: record.sessionId,
    location: record.location,
    provider: record.provider,
    accountHome: record.accountHome,
    providerHandleChain: record.providerHandleChain,
    providerContextBoundary: record.providerContextBoundary ?? null,
    forkedFrom: record.forkedFrom ?? null,
    conversationCommand: record.conversationCommand ?? null,
    lastRunPlacement: record.lastRunPlacement ?? null,
    pendingProviderSwitch: record.pendingProviderSwitch ?? null,
    providerHandoff: record.providerHandoff ?? null,
    permissionMode: record.permissionMode ?? null,
    sleptAt: record.sleptAt ?? null,
    lease: {
      runtimeFence: record.lease.runtimeFence,
      claimStatus: record.lease.claimStatus,
      handoffStage: record.lease.handoffStage,
      reservedSpawnToken: record.lease.reservedSpawnToken,
      ownerProcess: record.lease.ownerProcess,
      provenHandleLinkId: record.lease.provenHandleLinkId,
      claimKeyId: record.lease.claimKeyId,
      unreconciled: record.lease.unreconciled
    }
  })
}

export function readJournalQuestionRecord(
  db: Database.Database,
  sessionId: string
): AgentSessionRecord {
  const row = db
    .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
    .get(sessionId)
  const value: unknown = row ? JSON.parse(String(row.record_json)) : null
  if (!isReadableAgentSessionStoreRecord(sessionId, value)) {
    throw new Error('question authority session is missing or unreadable')
  }
  return decodePersistedAgentSessionRecord(value).record
}

export function assertJournalQuestionSession(
  db: Database.Database,
  identity: JournalQuestionGrant['target']
): void {
  const record = readJournalQuestionRecord(db, identity.sessionId)
  if (
    identity.chatId !== identity.sessionId ||
    record.location.executionHostId !== 'local' ||
    record.location.wslDistro !== null ||
    record.sleptAt !== undefined ||
    record.pendingProviderSwitch !== undefined ||
    record.lease.ownerProcess?.hostId !== 'local' ||
    record.lease.handoffStage !== null ||
    record.lease.unreconciled ||
    record.lease.claimStatus !== 'live' ||
    !record.lease.ownerProcess ||
    record.lease.runtimeFence !== identity.fence ||
    journalQuestionRecordDigest(record) !== identity.recordDigest
  ) {
    throw new Error('question authority session scope changed')
  }
}

export function assertJournalQuestionScope(
  db: Database.Database,
  identity: JournalQuestionGrant['target']
): void {
  const scope = db
    .prepare('SELECT generation,blocked FROM journal_question_authority_scopes WHERE bot_id=?')
    .get(identity.botId)
  // External bot/workflow ownership has no reconciler yet; absent scopes remain closed.
  if (
    !scope ||
    Number(scope.blocked) !== 0 ||
    Number(scope.generation) !== identity.scopeGeneration
  ) {
    throw new Error('question authority external scope is blocked or changed')
  }
}

export function assertJournalQuestionGeneration(
  db: Database.Database,
  grant: JournalQuestionGrant
): void {
  const state = db
    .prepare(
      'SELECT installation_id,writer_generation FROM journal_question_authority_state WHERE singleton=1'
    )
    .get()
  if (
    !state ||
    state.installation_id !== grant.installationId ||
    Number(state.writer_generation) !== grant.writerGeneration
  ) {
    throw new Error('question authority installation or writer generation changed')
  }
}

export function readJournalQuestionGrant(db: Database.Database, grantId: string) {
  const row = db.prepare('SELECT * FROM journal_question_grants WHERE grant_id=?').get(grantId)
  if (!row) {
    throw new Error('question grant is missing')
  }
  const grant = journalQuestionGrantSchema.parse(JSON.parse(String(row.grant_json)))
  if (
    !Number.isSafeInteger(Number(row.generation)) ||
    Number(row.generation) < 0 ||
    (row.revoked !== 0 && row.revoked !== 1) ||
    grant.grantId !== grantId ||
    grant.coordinator.botId !== row.coordinator_bot_id ||
    grant.coordinator.sessionId !== row.coordinator_session_id ||
    grant.target.botId !== row.target_bot_id ||
    grant.target.sessionId !== row.target_session_id
  ) {
    throw new Error('question grant identity is unreadable')
  }
  return { grant, generation: Number(row.generation), revoked: Number(row.revoked) !== 0 }
}

export function assertJournalQuestionOffered(
  db: Database.Database,
  grant: JournalQuestionGrant
): void {
  const item = journalDomainTimelineReads(db, {
    sessionId: grant.target.sessionId,
    epoch: grant.epoch
  }).item(grant.itemId)
  if (
    !item ||
    item.revision !== grant.revision ||
    item.body.kind !== 'question' ||
    item.body.resolution.state !== 'pending' ||
    coordinatorQuestionDigest(item.body) !== grant.questionDigest
  ) {
    throw new Error('question grant pending item changed')
  }
  const owner = db
    .prepare(`SELECT owner_fence FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
    .get(grant.target.sessionId, grant.epoch, grant.itemId)
  const head = db
    .prepare('SELECT highest_fence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(grant.target.sessionId, grant.epoch)
  if (
    !owner ||
    !head ||
    Number(owner.owner_fence) !== grant.target.fence ||
    Number(head.highest_fence) !== grant.target.fence
  ) {
    throw new Error('question grant provider fence changed')
  }
  const questions = agentSessionPromptQuestions(item.body)
  if (
    item.body.freeTextInput ||
    item.body.freeTextQuestionId ||
    questions.length === 0 ||
    new Set(questions.map((question) => question.id)).size !== questions.length ||
    questions.some(
      (question) =>
        question.freeTextInput || question.freeTextQuestionId || question.options.length === 0
    )
  ) {
    throw new Error('question grant requires offered structured options')
  }
  for (const subset of grant.allowedSubsets) {
    const question = questions.find((entry) => entry.id === subset.questionId)
    if (
      !question ||
      (!question.multiSelect && subset.optionIds.length !== 1) ||
      JSON.stringify(normalizeOptionSubset(subset.optionIds)) !==
        JSON.stringify(subset.optionIds) ||
      subset.optionIds.some((id) => !question.options.some((option) => option.id === id))
    ) {
      throw new Error('question grant subset is not offered')
    }
  }
  if (
    questions.some(
      (question) => !grant.allowedSubsets.some((subset) => subset.questionId === question.id)
    )
  ) {
    throw new Error('question grant review is incomplete')
  }
}

export function applyJournalQuestionAuthority(
  db: Database.Database,
  effect: JournalQuestionAuthorityEffect,
  now = Date.now()
): JournalQuestionAuthorityResult {
  requireQuestionAuthorityTransaction(db)
  if (effect.kind === 'issue') {
    const grant = journalQuestionGrantSchema.parse(effect.grant)
    if (
      grant.coordinator.sessionId === grant.target.sessionId ||
      grant.expiresAt <= now ||
      grant.ownerReview.reviewedAt > now ||
      grant.expiresAt - grant.ownerReview.reviewedAt > 86_400_000
    ) {
      throw new Error('question grant review or expiry is invalid')
    }
    assertJournalQuestionGeneration(db, grant)
    for (const identity of [grant.coordinator, grant.target]) {
      assertJournalQuestionScope(db, identity)
      assertJournalQuestionSession(db, identity)
    }
    assertJournalQuestionOffered(db, grant)
    db.prepare(`INSERT INTO journal_question_grants VALUES(?,?,?,?,?,0,0,?)`).run(
      grant.grantId,
      grant.coordinator.botId,
      grant.coordinator.sessionId,
      grant.target.botId,
      grant.target.sessionId,
      JSON.stringify(grant)
    )
    return { kind: 'question-authority', generation: 0 }
  }
  if (effect.kind === 'revoke') {
    const row = readJournalQuestionGrant(db, effect.grantId)
    if (row.revoked && row.generation === effect.expectedGeneration + 1) {
      return { kind: 'question-authority', generation: row.generation }
    }
    if (row.generation !== effect.expectedGeneration || row.revoked) {
      throw new Error('question grant revoke generation changed')
    }
    db.prepare(
      'UPDATE journal_question_grants SET revoked=1,generation=generation+1 WHERE grant_id=?'
    ).run(effect.grantId)
    return { kind: 'question-authority', generation: row.generation + 1 }
  }
  if (effect.scope.kind === 'session') {
    invalidateJournalQuestionSession(db, effect.scope.sessionId)
    return { kind: 'question-authority', generation: 0 }
  }
  const botId = effect.scope.botId
  db.prepare(`INSERT INTO journal_question_authority_scopes VALUES(?,1,1)
    ON CONFLICT(bot_id) DO UPDATE SET generation=generation+1,blocked=1`).run(botId)
  db.prepare(`UPDATE journal_question_grants SET revoked=1,generation=generation+1
    WHERE revoked=0 AND (coordinator_bot_id=? OR target_bot_id=?)`).run(botId, botId)
  const scope = db
    .prepare('SELECT generation FROM journal_question_authority_scopes WHERE bot_id=?')
    .get(botId)!
  return { kind: 'question-authority', generation: Number(scope.generation) }
}

export function invalidateJournalQuestionSession(db: Database.Database, sessionId: string): void {
  requireQuestionAuthorityTransaction(db)
  db.prepare(`UPDATE journal_question_grants SET revoked=1,generation=generation+1
    WHERE revoked=0 AND (coordinator_session_id=? OR target_session_id=?)`).run(
    sessionId,
    sessionId
  )
}

/** Identity stays unknown until a future authenticated host installation binding is implemented. */
export function restartJournalQuestionAuthority(db: Database.Database): void {
  requireQuestionAuthorityTransaction(db)
  db.exec(`UPDATE journal_question_authority_state SET installation_id=NULL,writer_generation=writer_generation+1;
    UPDATE journal_question_authority_scopes SET blocked=1,generation=generation+1;
    UPDATE journal_question_grants SET revoked=1,generation=generation+1 WHERE revoked=0;`)
}
