import { describe, expect, it } from 'vitest'
import { isGrantSqlRow, ownerEvidenceOf, type GrantSqlRow } from './question-authority-row'

const row: GrantSqlRow = {
  grant_id: 'grant',
  host_scope: 'local',
  coordinator_session_id: 'chief-session',
  coordinator_bot_id: 'chief',
  coordinator_chat_id: 'chief-chat',
  target_bot_id: 'target',
  target_chat_id: 'target-chat',
  target_session_id: 'target-session',
  dispatch_id: null,
  task_id: null,
  item_id: 'item',
  item_revision: 1,
  runtime_fence: 7,
  question_digest: 'digest',
  allowed_subsets_json: '[]',
  owner_evidence_json: '{}',
  created_at: 100,
  expires_at: 200,
  revoke_generation: 0,
  revoked_at: null,
  revoked_reason: null
}

const evidence = {
  surface: 'desktop',
  clientKind: null,
  deviceId: null,
  reviewedDigest: 'digest',
  reviewedAt: 100
}

describe('persisted question authority row guards', () => {
  it('accepts the stored column types and rejects missing or malformed identities and counters', () => {
    expect(isGrantSqlRow(row)).toBe(true)
    for (const invalid of [
      null,
      [],
      {},
      { ...row, grant_id: 1 },
      { ...row, dispatch_id: false },
      { ...row, runtime_fence: '7' },
      { ...row, item_revision: 1.5 },
      { ...row, expires_at: Infinity },
      { ...row, revoked_at: '100' }
    ]) {
      expect(isGrantSqlRow(invalid)).toBe(false)
    }
  })

  it('decodes owner evidence and refuses unproven transport fields', () => {
    expect(ownerEvidenceOf(JSON.stringify(evidence))).toEqual(evidence)
    for (const invalid of [
      null,
      {},
      { ...evidence, surface: 'unknown' },
      { ...evidence, clientKind: 7 },
      { ...evidence, deviceId: [] },
      { ...evidence, reviewedAt: '100' },
      { ...evidence, reviewedAt: 0.5 }
    ]) {
      expect(() => ownerEvidenceOf(JSON.stringify(invalid))).toThrow()
    }
  })
})
