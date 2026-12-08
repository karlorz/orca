import type { CoordinatorQuestionOwnerEvidence } from './question-authority-store'

export type GrantSqlRow = {
  grant_id: string
  host_scope: string
  coordinator_session_id: string
  coordinator_bot_id: string
  coordinator_chat_id: string
  target_bot_id: string
  target_chat_id: string
  target_session_id: string
  dispatch_id: string | null
  task_id: string | null
  item_id: string
  item_revision: number
  runtime_fence: number
  question_digest: string
  allowed_subsets_json: string
  owner_evidence_json: string
  created_at: number
  expires_at: number
  revoke_generation: number
  revoked_at: number | null
  revoked_reason: string | null
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isGrantSqlRow(value: unknown): value is GrantSqlRow {
  if (!isRecord(value)) {
    return false
  }
  const strings = [
    'grant_id',
    'host_scope',
    'coordinator_session_id',
    'coordinator_bot_id',
    'coordinator_chat_id',
    'target_bot_id',
    'target_chat_id',
    'target_session_id',
    'item_id',
    'question_digest',
    'allowed_subsets_json',
    'owner_evidence_json'
  ]
  const nullableStrings = ['dispatch_id', 'task_id', 'revoked_reason']
  const numbers = [
    'item_revision',
    'runtime_fence',
    'created_at',
    'expires_at',
    'revoke_generation'
  ]
  return (
    strings.every((key) => typeof value[key] === 'string') &&
    nullableStrings.every((key) => value[key] === null || typeof value[key] === 'string') &&
    numbers.every((key) => typeof value[key] === 'number' && Number.isSafeInteger(value[key])) &&
    (value.revoked_at === null ||
      (typeof value.revoked_at === 'number' && Number.isSafeInteger(value.revoked_at)))
  )
}

export function ownerEvidenceOf(value: string): CoordinatorQuestionOwnerEvidence {
  const parsed: unknown = JSON.parse(value)
  if (
    !isRecord(parsed) ||
    (parsed.surface !== 'desktop' &&
      parsed.surface !== 'paired-mobile' &&
      parsed.surface !== 'paired-window') ||
    (parsed.clientKind !== null && typeof parsed.clientKind !== 'string') ||
    (parsed.deviceId !== null && typeof parsed.deviceId !== 'string') ||
    typeof parsed.reviewedDigest !== 'string' ||
    typeof parsed.reviewedAt !== 'number' ||
    !Number.isSafeInteger(parsed.reviewedAt)
  ) {
    throw new Error('question authority owner evidence is unreadable')
  }
  return {
    surface: parsed.surface,
    clientKind: parsed.clientKind,
    deviceId: parsed.deviceId,
    reviewedDigest: parsed.reviewedDigest,
    reviewedAt: parsed.reviewedAt
  }
}
