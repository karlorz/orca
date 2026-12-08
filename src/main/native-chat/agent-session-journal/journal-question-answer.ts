import type Database from '../../sqlite/sync-database'
import { parseAgentSessionOperationTimestamp } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  coordinatorAnswersWithinGrant,
  coordinatorQuestionCallerKey,
  normalizeOptionSubset
} from '../../../shared/orchestration/questions/coordinator-question-authority'
import {
  legacyAgentSessionSelectedOptionId,
  agentSessionPromptQuestions
} from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { JournalPromptMutationInput } from './journal-store-contracts'
import type {
  JournalDelegatedQuestionAnswer,
  JournalQuestionGrant
} from './journal-question-authority-contract'
import {
  journalQuestionFingerprint,
  assertJournalQuestionGeneration,
  assertJournalQuestionOffered,
  assertJournalQuestionScope,
  assertJournalQuestionSession,
  readJournalQuestionGrant,
  readJournalQuestionRecord,
  requireQuestionAuthorityTransaction
} from './journal-question-authority'
import { readCommandReceipt, insertCommandReceiptIfAbsent } from './writing/command-receipt-table'
import { CommandReceiptExistsError } from './writing/command-receipt-transaction'
import { promptAnswerReceipt } from './writing/command-receipt-prompt-answer'
import { journalDomainTimelineReads } from './journal-domain-timeline-reads'
import { applyJournalDomainPromptMutation } from './journal-domain-prompt-mutation'
import type { CommandReceipt } from './writing/command-receipt-schema'

export function journalQuestionAnswerFingerprint(
  authority: JournalDelegatedQuestionAnswer,
  input: JournalPromptMutationInput
): string {
  const answers = input.resolution.answers
    ?.map((answer) => ({
      questionId: answer.questionId,
      optionIds: normalizeOptionSubset(answer.optionIds),
      ...(answer.other === undefined ? {} : { other: answer.other }),
      ...(answer.attachments === undefined ? {} : { attachments: answer.attachments })
    }))
    .sort((a, b) => (a.questionId < b.questionId ? -1 : a.questionId > b.questionId ? 1 : 0))
  return journalQuestionFingerprint({
    grantId: authority.grantId,
    generation: authority.generation,
    installationId: authority.installationId,
    coordinator: [
      authority.coordinator.botId,
      authority.coordinator.chatId,
      authority.coordinator.sessionId
    ],
    target: [authority.target.botId, authority.target.chatId, authority.target.sessionId],
    itemId: input.itemId,
    expectedRevision: input.expectedRevision,
    fence: input.options.fence,
    turnScope: input.options.turnScope,
    kind: input.kind,
    state: input.resolution.state,
    selectedOptionId: input.resolution.selectedOptionId,
    answers,
    feedback: input.resolution.feedback
  })
}

function sameIdentity(
  left: JournalDelegatedQuestionAnswer['target'],
  right: JournalQuestionGrant['target']
): boolean {
  return (
    left.botId === right.botId && left.chatId === right.chatId && left.sessionId === right.sessionId
  )
}

/** Called only from the prompt command, within the sole writer's accepting savepoint. */
export function applyJournalDelegatedQuestionAnswer(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  authority: JournalDelegatedQuestionAnswer,
  input: JournalPromptMutationInput,
  now: number
) {
  requireQuestionAuthorityTransaction(db)
  if (parseAgentSessionOperationTimestamp(authority.operationId) === null) {
    throw new Error('question answer operation id is invalid')
  }
  if (
    Object.keys(input.options).some((key) => key !== 'fence' && key !== 'turnScope') ||
    input.resolution.answers?.some(
      (answer) => answer.optionIds.length !== new Set(answer.optionIds).size
    )
  ) {
    throw new Error('question answer payload is not canonical')
  }
  const { grant, generation, revoked } = readJournalQuestionGrant(db, authority.grantId)
  if (
    authority.installationId !== grant.installationId ||
    !sameIdentity(authority.coordinator, grant.coordinator) ||
    !sameIdentity(authority.target, grant.target) ||
    target.sessionId !== grant.target.sessionId ||
    target.epoch !== grant.epoch ||
    input.itemId !== grant.itemId
  ) {
    throw new Error('question answer caller or target scope changed')
  }
  // Host read authorization is still required; revoked answer authority never supplies it.
  readJournalQuestionRecord(db, authority.coordinator.sessionId)
  const callerKey = `${coordinatorQuestionCallerKey(grant.grantId)}:${grant.coordinator.sessionId}`
  const fingerprint = journalQuestionAnswerFingerprint(authority, input)
  const scope = { kind: 'caller', callerKey } as const
  const existing = readCommandReceipt(db, scope, authority.operationId)
  if (existing.verdict === 'readable' && existing.receipt.fingerprint === fingerprint) {
    const use = db
      .prepare(
        `SELECT caller_key,operation_id,fingerprint FROM journal_question_uses WHERE grant_id=?`
      )
      .get(grant.grantId)
    if (
      existing.receipt.sessionId !== target.sessionId ||
      existing.receipt.method !== 'agentSession.respondTo:question' ||
      existing.receipt.status !== 'accepted' ||
      !use ||
      use.caller_key !== callerKey ||
      use.operation_id !== authority.operationId ||
      use.fingerprint !== fingerprint
    ) {
      throw new Error('question accepted receipt and use are inconsistent')
    }
  }
  if (existing.verdict !== 'absent') {
    throw new CommandReceiptExistsError(
      existing.verdict === 'unreadable'
        ? { inserted: false, reason: 'unreadable', existing }
        : {
            inserted: false,
            reason: existing.receipt.fingerprint === fingerprint ? 'duplicate' : 'conflict',
            existing
          }
    )
  }
  if (revoked || generation !== authority.generation || grant.expiresAt <= now) {
    throw new Error('question grant is revoked, changed or expired')
  }
  assertJournalQuestionGeneration(db, grant)
  for (const identity of [grant.coordinator, grant.target]) {
    assertJournalQuestionScope(db, identity)
    assertJournalQuestionSession(db, identity)
  }
  assertJournalQuestionOffered(db, grant)
  const item = journalDomainTimelineReads(db, target).item(input.itemId)
  const offeredScope = item?.turnScope
  const answerScope = input.options.turnScope
  if (
    !offeredScope ||
    !answerScope ||
    journalQuestionFingerprint(offeredScope) !== journalQuestionFingerprint(answerScope)
  ) {
    throw new Error('question answer turn scope changed')
  }
  const answers = input.resolution.answers
  if (
    !item ||
    item.body.kind !== 'question' ||
    input.kind !== 'question' ||
    input.expectedRevision !== grant.revision ||
    input.options.fence !== grant.target.fence ||
    Object.keys(input.options).some((key) => key !== 'fence' && key !== 'turnScope') ||
    input.resolution.state !== 'resolved' ||
    input.resolution.feedback !== undefined ||
    !answers ||
    answers.some(
      (answer) =>
        answer.other !== undefined ||
        answer.attachments !== undefined ||
        answer.optionIds.length !== new Set(answer.optionIds).size
    ) ||
    answers.length !== agentSessionPromptQuestions(item.body).length ||
    !coordinatorAnswersWithinGrant(grant, answers) ||
    input.resolution.selectedOptionId !== legacyAgentSessionSelectedOptionId(item.body, answers)
  ) {
    throw new Error('question answer is outside the reviewed structured subset')
  }
  const result = applyJournalDomainPromptMutation(
    db,
    target,
    {
      ...input,
      resolution: {
        state: 'resolved',
        selectedOptionId: input.resolution.selectedOptionId,
        answers,
        resolvedBy: callerKey,
        resolvedAt: now
      }
    },
    now
  )
  const resolution = result.coordinates.at(-1)?.promptAnswer
  if (!resolution) {
    throw new Error('question answer did not write an accepting prompt')
  }
  const receipt: CommandReceipt = {
    operationId: authority.operationId,
    sessionId: target.sessionId,
    callerKey,
    method: 'agentSession.respondTo:question',
    fingerprint,
    status: 'accepted',
    result: promptAnswerReceipt(resolution),
    acceptedAt: now
  }
  const inserted = insertCommandReceiptIfAbsent(db, scope, receipt)
  if (!inserted.inserted) {
    throw new CommandReceiptExistsError(inserted)
  }
  db.prepare('INSERT INTO journal_question_uses VALUES(?,?,?,?,?)').run(
    grant.grantId,
    callerKey,
    authority.operationId,
    fingerprint,
    now
  )
  return { result, receipt }
}
