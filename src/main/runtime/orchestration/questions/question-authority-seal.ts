/** Sealing one pending question for a coordinator chat: the owner's review is the whole eligibility
 *  proof, so every fact the coordinator will be held to is written here and nowhere inferred later. */
import { randomUUID } from 'node:crypto'
import { requireReleasedQuestionAuthority } from './question-authority-release'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { createCanonicalOrcaSessionResolver } from '../addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { readAgentSessionRecordStore } from '../addressing/session-lineage/structured-session-lineage'
import { structuredWorkerHostScope } from '../terminal-authority/structured-sessions/structured-worker-identity'
import {
  COORDINATOR_QUESTION_GRANT_MAX_TTL_MS,
  COORDINATOR_QUESTION_HOST_SCOPE,
  coordinatorQuestionDigest,
  coordinatorQuestionGrantIsLive,
  normalizeOptionSubset,
  type CoordinatorQuestionAllowedSubset
} from '../../../../shared/orchestration/questions/coordinator-question-authority'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentJournalQuestionItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  insertQuestionGrant,
  readQuestionGrant,
  type CoordinatorQuestionGrantRow,
  type CoordinatorQuestionOwnerEvidence
} from './question-authority-store'

const NO_EFFECTS = { effectsApplied: false } as const

function refuse(code: string, message: string): OrchestrationError {
  return new OrchestrationError(code, message, NO_EFFECTS)
}

export type PendingQuestionItem = { revision: number; body: AgentJournalQuestionItem }

/** The question item by its journal id, pending or settled; throws when the chat cannot be read. */
export async function readQuestionItem(
  sessionId: string,
  itemId: string
): Promise<PendingQuestionItem | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw refuse(
      'question_unreadable',
      'No chat host is running on this Orca, so nothing was sealed.'
    )
  }
  const item = await host.approvalPrompt(sessionId, itemId)
  return item?.body.kind === 'question' ? { revision: item.revision, body: item.body } : null
}

/** The Dispatch that started this chat, when one did; a chat a person opened has none. */
function dispatchOf(
  db: OrchestrationDb,
  sessionId: string
): { dispatchId: string; taskId: string | null } | null {
  const row = db.db
    .prepare(
      `SELECT id, task_id FROM dispatch_contexts
       WHERE assignee_orca_session_id = ? AND status = 'dispatched' LIMIT 1`
    )
    .get(sessionId)
  if (!row) {
    return null
  }
  if (typeof row.id !== 'string' || (row.task_id !== null && typeof row.task_id !== 'string')) {
    throw refuse(
      'question_unreadable',
      'The dispatch identity is unreadable, so nothing was sealed.'
    )
  }
  return { dispatchId: row.id, taskId: row.task_id }
}

function assertSubsetsOffered(
  body: AgentJournalQuestionItem,
  allowedSubsets: readonly CoordinatorQuestionAllowedSubset[]
): CoordinatorQuestionAllowedSubset[] {
  const questions = agentSessionPromptQuestions(body)
  const offered = new Map<string, AgentJournalQuestionItem['options']>()
  for (const question of questions) {
    offered.set(question.id, question.options)
  }
  const normalized = allowedSubsets.map((subset) => ({
    questionId: subset.questionId,
    optionIds: normalizeOptionSubset(subset.optionIds)
  }))
  for (const subset of normalized) {
    const options = offered.get(subset.questionId)
    if (!options) {
      throw refuse(
        'question_grant_subset_refused',
        `Question ${subset.questionId} is not one this item asks, so nothing was sealed.`
      )
    }
    const stray = subset.optionIds.find(
      (optionId) => !options.some((option) => option.id === optionId)
    )
    if (stray !== undefined) {
      throw refuse(
        'question_grant_subset_refused',
        `Option ${stray} is not offered by question ${subset.questionId}, so nothing was sealed.`
      )
    }
  }
  // A question with no allowed subset could never be answered, so the review is incomplete.
  for (const question of questions) {
    if (!normalized.some((subset) => subset.questionId === question.id)) {
      throw refuse(
        'question_grant_subset_refused',
        `Question ${question.id} has no allowed answer, so nothing was sealed. Pick the answers a coordinator may give, or answer it yourself.`
      )
    }
  }
  return normalized
}

export type SealQuestionGrantInput = {
  db: OrchestrationDb
  runtime: Pick<OrcaRuntimeService, 'bots'>
  params: {
    botId: string
    chatId: string
    sessionId: string
    itemId: string
    expectedRevision: number
    expectedFence: number
    questionDigest: string
    allowedSubsets: readonly CoordinatorQuestionAllowedSubset[]
    ttlMs?: number
  }
  ownerEvidence: CoordinatorQuestionOwnerEvidence
  now: number
}

/**
 * The owner's seal. The coordinator is always the target bot's own Chat: a person never names one,
 * so no caller can widen the lineage that may answer.
 */
export async function sealQuestionGrant(
  input: SealQuestionGrantInput
): Promise<CoordinatorQuestionGrantRow> {
  requireReleasedQuestionAuthority()
  const { db, runtime, params, ownerEvidence, now } = input
  const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
  if (!bot) {
    throw refuse('question_grant_target_mismatch', `No bot ${params.botId} on this Orca.`)
  }
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(params.sessionId) ?? null
  if (!store || !record) {
    throw refuse(
      'question_unreadable',
      `Orca cannot read chat ${params.sessionId}, so nothing was sealed.`
    )
  }
  if (!structuredWorkerHostScope(record.location)) {
    throw refuse(
      'question_grant_host_mismatch',
      'That chat runs on another host, and a sealed question answers only where Orca can read it.'
    )
  }
  const rootOf = createCanonicalOrcaSessionResolver(store)
  if (!isOrcaSessionId(params.sessionId)) {
    throw refuse(
      'question_grant_target_mismatch',
      `${params.sessionId} is not an Orca session this host can name.`
    )
  }
  if (botOfSession(runtime.bots, params.sessionId)?.id !== bot.id) {
    throw refuse(
      'question_grant_target_mismatch',
      `Chat ${params.sessionId} is not one of ${bot.name}'s chats, so nothing was sealed.`
    )
  }
  const targetChatId = rootOf(params.sessionId)
  if (targetChatId !== params.chatId) {
    throw refuse(
      'question_grant_target_mismatch',
      `Chat ${params.sessionId} belongs to ${targetChatId}, not ${params.chatId}.`
    )
  }
  if (!bot.chatSessionId || !isOrcaSessionId(bot.chatSessionId)) {
    throw refuse(
      'question_grant_lineage_mismatch',
      `${bot.name} has no Chat yet, so there is no coordinator to seal this question for. Open the bot's Chat first.`
    )
  }
  const coordinatorChatId = rootOf(bot.chatSessionId)
  if (coordinatorChatId === targetChatId) {
    throw refuse(
      'question_grant_lineage_mismatch',
      'A chat cannot be sealed its own question; answer it in the chat, or seal it for the coordinator.'
    )
  }
  const item = await readQuestionItem(params.sessionId, params.itemId)
  if (!item || item.body.resolution.state !== 'pending') {
    throw refuse(
      'question_not_pending',
      `Question ${params.itemId} is not waiting for an answer, so nothing was sealed.`
    )
  }
  if (item.revision !== params.expectedRevision) {
    throw refuse(
      'question_grant_stale',
      `Question ${params.itemId} changed since it was read; review it again before sealing.`
    )
  }
  const fence = record.currentFence
  if (fence !== params.expectedFence) {
    throw refuse(
      'question_grant_stale',
      `Chat ${params.sessionId} has moved on since it was read; review the question again.`
    )
  }
  const digest = coordinatorQuestionDigest(item.body)
  if (digest !== params.questionDigest) {
    throw refuse(
      'question_grant_stale',
      'The question text or its options changed since they were reviewed, so nothing was sealed.'
    )
  }
  const allowedSubsets = assertSubsetsOffered(item.body, params.allowedSubsets)
  const dispatch = dispatchOf(db, params.sessionId)
  const ttlMs = Math.min(
    params.ttlMs ?? COORDINATOR_QUESTION_GRANT_MAX_TTL_MS,
    COORDINATOR_QUESTION_GRANT_MAX_TTL_MS
  )
  const grant: CoordinatorQuestionGrantRow = {
    grantId: `question_grant_${randomUUID()}`,
    hostScope: COORDINATOR_QUESTION_HOST_SCOPE,
    coordinatorSessionId: bot.chatSessionId,
    coordinatorBotId: bot.id,
    coordinatorChatId,
    targetBotId: bot.id,
    targetChatId,
    targetSessionId: params.sessionId,
    dispatchId: dispatch?.dispatchId ?? null,
    taskId: dispatch?.taskId ?? null,
    itemId: params.itemId,
    itemRevision: item.revision,
    runtimeFence: fence,
    questionDigest: digest,
    allowedSubsets,
    createdAt: now,
    expiresAt: now + ttlMs,
    revokeGeneration: 0,
    revokedAt: null,
    revokedReason: null,
    ownerEvidence: { ...ownerEvidence, reviewedDigest: digest, reviewedAt: now }
  }
  insertQuestionGrant(db, grant)
  return grant
}

/** The grant as stored, refused when absent or already closed; a coordinator never sees a dead one. */
export function requireQuestionGrant(
  db: OrchestrationDb,
  grantId: string,
  now: number
): CoordinatorQuestionGrantRow {
  const grant = readQuestionGrant(db, grantId)
  if (!grant) {
    throw refuse('question_grant_missing', `No question authority ${grantId} on this Orca.`)
  }
  if (grant.revokedAt !== null) {
    throw refuse(
      'question_grant_revoked',
      `Question authority ${grantId} was revoked${grant.revokedReason ? `: ${grant.revokedReason}` : ''}.`
    )
  }
  if (!coordinatorQuestionGrantIsLive(grant, now)) {
    throw refuse('question_grant_expired', `Question authority ${grantId} has expired.`)
  }
  return grant
}
