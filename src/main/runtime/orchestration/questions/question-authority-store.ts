// The durable side of exact-question authority: what the owner sealed, and which answers asked for it.
// Admission is one conditional insert, so a revoke that commits first wins without a second lock.
import type { OrchestrationDb } from '../db/orchestration-db'
import type {
  CoordinatorQuestionAllowedSubset,
  CoordinatorQuestionGrant
} from '../../../../shared/orchestration/questions/coordinator-question-authority'
import { COORDINATOR_QUESTION_HOST_SCOPE } from '../../../../shared/orchestration/questions/coordinator-question-authority'
import {
  isRecord,
  isGrantSqlRow,
  ownerEvidenceOf,
  type GrantSqlRow
} from './question-authority-row'

/** What the person's own transport proved when the grant was made; never accepted from a caller. */
export type CoordinatorQuestionOwnerEvidence = {
  surface: 'desktop' | 'paired-mobile' | 'paired-window'
  clientKind: string | null
  deviceId: string | null
  reviewedDigest: string
  reviewedAt: number
}

export type CoordinatorQuestionGrantRow = CoordinatorQuestionGrant & {
  ownerEvidence: CoordinatorQuestionOwnerEvidence
}

function subsetsOf(value: string): CoordinatorQuestionAllowedSubset[] {
  const parsed: unknown = JSON.parse(value)
  return Array.isArray(parsed)
    ? parsed.flatMap((entry): CoordinatorQuestionAllowedSubset[] => {
        if (!isRecord(entry)) {
          return []
        }
        const record = entry
        if (
          typeof record.questionId !== 'string' ||
          !Array.isArray(record.optionIds) ||
          !record.optionIds.every((optionId) => typeof optionId === 'string')
        ) {
          return []
        }
        return [{ questionId: record.questionId, optionIds: record.optionIds }]
      })
    : []
}

function toGrant(row: GrantSqlRow): CoordinatorQuestionGrantRow | null {
  // A row this host did not seal for itself proves nothing about this host's questions.
  if (row.host_scope !== COORDINATOR_QUESTION_HOST_SCOPE) {
    return null
  }
  return {
    grantId: row.grant_id,
    hostScope: COORDINATOR_QUESTION_HOST_SCOPE,
    coordinatorSessionId: row.coordinator_session_id,
    coordinatorBotId: row.coordinator_bot_id,
    coordinatorChatId: row.coordinator_chat_id,
    targetBotId: row.target_bot_id,
    targetChatId: row.target_chat_id,
    targetSessionId: row.target_session_id,
    dispatchId: row.dispatch_id,
    taskId: row.task_id,
    itemId: row.item_id,
    itemRevision: row.item_revision,
    runtimeFence: row.runtime_fence,
    questionDigest: row.question_digest,
    allowedSubsets: subsetsOf(row.allowed_subsets_json),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokeGeneration: row.revoke_generation,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    ownerEvidence: ownerEvidenceOf(row.owner_evidence_json)
  }
}

export function readQuestionGrant(
  db: OrchestrationDb,
  grantId: string
): CoordinatorQuestionGrantRow | null {
  const row = db.db
    .prepare('SELECT * FROM question_authority_grants WHERE grant_id = ?')
    .get(grantId)
  if (!row) {
    return null
  }
  if (!isGrantSqlRow(row)) {
    throw new Error('question authority grant row is unreadable')
  }
  return toGrant(row)
}

/** The live grant a target's own chat may use for one item, newest first; a revoked one never matches. */
export function readLiveQuestionGrantForItem(
  db: OrchestrationDb,
  targetSessionId: string,
  itemId: string,
  now: number
): CoordinatorQuestionGrantRow | null {
  const row = db.db
    .prepare(
      `SELECT * FROM question_authority_grants
       WHERE target_session_id = ? AND item_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(targetSessionId, itemId, now)
  if (!row) {
    return null
  }
  if (!isGrantSqlRow(row)) {
    throw new Error('question authority grant row is unreadable')
  }
  return toGrant(row)
}

export function insertQuestionGrant(db: OrchestrationDb, grant: CoordinatorQuestionGrantRow): void {
  db.db
    .prepare(
      `INSERT INTO question_authority_grants (
         grant_id, host_scope, coordinator_session_id, coordinator_bot_id, coordinator_chat_id,
         target_bot_id, target_chat_id, target_session_id, dispatch_id, task_id, item_id,
         item_revision, runtime_fence, question_digest, allowed_subsets_json, owner_evidence_json,
         created_at, expires_at, revoke_generation, revoked_at, revoked_reason
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      grant.grantId,
      grant.hostScope,
      grant.coordinatorSessionId,
      grant.coordinatorBotId,
      grant.coordinatorChatId,
      grant.targetBotId,
      grant.targetChatId,
      grant.targetSessionId,
      grant.dispatchId,
      grant.taskId,
      grant.itemId,
      grant.itemRevision,
      grant.runtimeFence,
      grant.questionDigest,
      JSON.stringify(grant.allowedSubsets),
      JSON.stringify(grant.ownerEvidence),
      grant.createdAt,
      grant.expiresAt,
      grant.revokeGeneration,
      grant.revokedAt,
      grant.revokedReason
    )
}

/** Bumps the generation and closes the grant; a repeat revoke reports the generation it already had. */
export function revokeQuestionGrant(
  db: OrchestrationDb,
  grantId: string,
  reason: string | null,
  now: number
): { found: boolean; revokeGeneration: number; alreadyRevoked: boolean } {
  const current = readQuestionGrant(db, grantId)
  if (!current) {
    return { found: false, revokeGeneration: 0, alreadyRevoked: false }
  }
  if (current.revokedAt !== null) {
    return { found: true, revokeGeneration: current.revokeGeneration, alreadyRevoked: true }
  }
  // Why: a revoke is one statement, so it either lands before an admission or after it, never between.
  db.db
    .prepare(
      `UPDATE question_authority_grants
       SET revoked_at = ?, revoked_reason = ?, revoke_generation = revoke_generation + 1
       WHERE grant_id = ? AND revoked_at IS NULL`
    )
    .run(now, reason, grantId)
  const updated = readQuestionGrant(db, grantId)
  return {
    found: true,
    revokeGeneration: updated?.revokeGeneration ?? current.revokeGeneration,
    alreadyRevoked: false
  }
}

export type CoordinatorQuestionUse = {
  operationId: string
  revokeGeneration: number
  itemId: string
  itemRevision: number
  runtimeFence: number
  recordedAt: number
}

export function readQuestionGrantUse(
  db: OrchestrationDb,
  grantId: string,
  operationId: string
): CoordinatorQuestionUse | null {
  const row = db.db
    .prepare(
      `SELECT operation_id, revoke_generation, item_id, item_revision, runtime_fence, recorded_at
       FROM question_authority_uses WHERE grant_id = ? AND operation_id = ?`
    )
    .get(grantId, operationId)
  if (!row) {
    return null
  }
  if (
    typeof row.operation_id !== 'string' ||
    typeof row.item_id !== 'string' ||
    typeof row.revoke_generation !== 'number' ||
    !Number.isSafeInteger(row.revoke_generation) ||
    typeof row.item_revision !== 'number' ||
    !Number.isSafeInteger(row.item_revision) ||
    typeof row.runtime_fence !== 'number' ||
    !Number.isSafeInteger(row.runtime_fence) ||
    typeof row.recorded_at !== 'number' ||
    !Number.isSafeInteger(row.recorded_at)
  ) {
    throw new Error('question authority use row is unreadable')
  }
  return {
    operationId: row.operation_id,
    revokeGeneration: row.revoke_generation,
    itemId: row.item_id,
    itemRevision: row.item_revision,
    runtimeFence: row.runtime_fence,
    recordedAt: row.recorded_at
  }
}

/**
 * Admits one answer operation under a live grant, or reports which rule closed it. The conditional
 * insert is the serialization point: a revoke committed first leaves no row here.
 */
export function admitQuestionGrantUse(
  db: OrchestrationDb,
  input: {
    grantId: string
    operationId: string
    itemId: string
    itemRevision: number
    runtimeFence: number
    now: number
  }
): { admitted: boolean; replayed: boolean; use: CoordinatorQuestionUse | null } {
  const existing = readQuestionGrantUse(db, input.grantId, input.operationId)
  if (existing) {
    return { admitted: true, replayed: true, use: existing }
  }
  db.db
    .prepare(
      `INSERT INTO question_authority_uses (
         grant_id, operation_id, revoke_generation, item_id, item_revision, runtime_fence, recorded_at
       )
       SELECT ?, ?, revoke_generation, ?, ?, ?, ?
       FROM question_authority_grants
       WHERE grant_id = ? AND revoked_at IS NULL AND expires_at > ?
       ON CONFLICT (grant_id, operation_id) DO NOTHING`
    )
    .run(
      input.grantId,
      input.operationId,
      input.itemId,
      input.itemRevision,
      input.runtimeFence,
      input.now,
      input.grantId,
      input.now
    )
  const use = readQuestionGrantUse(db, input.grantId, input.operationId)
  return use
    ? { admitted: true, replayed: false, use }
    : { admitted: false, replayed: false, use: null }
}
