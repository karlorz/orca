import type { OrchestrationDb } from '../orchestration-db'

/**
 * Exact-question coordinator authority: one owner-sealed grant per pending journal item, and one use
 * row per answer a coordinator asked for. Both tables are append-mostly; only a revoke updates a grant.
 */
export function migrateV56(this: OrchestrationDb, current: number): void {
  if (current >= 56) {
    return
  }
  this.db.exec(`
    CREATE TABLE IF NOT EXISTS question_authority_grants (
      grant_id TEXT PRIMARY KEY,
      host_scope TEXT NOT NULL,
      coordinator_session_id TEXT NOT NULL,
      coordinator_bot_id TEXT NOT NULL,
      coordinator_chat_id TEXT NOT NULL,
      target_bot_id TEXT NOT NULL,
      target_chat_id TEXT NOT NULL,
      target_session_id TEXT NOT NULL,
      dispatch_id TEXT,
      task_id TEXT,
      item_id TEXT NOT NULL,
      item_revision INTEGER NOT NULL,
      runtime_fence INTEGER NOT NULL,
      question_digest TEXT NOT NULL,
      allowed_subsets_json TEXT NOT NULL,
      owner_evidence_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoke_generation INTEGER NOT NULL DEFAULT 0,
      revoked_at INTEGER,
      revoked_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS question_authority_grants_item
      ON question_authority_grants (target_session_id, item_id);
    CREATE INDEX IF NOT EXISTS question_authority_grants_coordinator
      ON question_authority_grants (coordinator_session_id, coordinator_chat_id);
    CREATE TABLE IF NOT EXISTS question_authority_uses (
      grant_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      revoke_generation INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      item_revision INTEGER NOT NULL,
      runtime_fence INTEGER NOT NULL,
      recorded_at INTEGER NOT NULL,
      PRIMARY KEY (grant_id, operation_id)
    );
  `)
}
