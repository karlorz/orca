import type Database from '../../../sqlite/sync-database'

/** Additive, unreachable authority storage; older writers never consult these tables. */
export function ensureJournalQuestionAuthoritySchema(db: Database.Database): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS journal_question_authority_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  installation_id TEXT,
  writer_generation INTEGER NOT NULL
);
INSERT OR IGNORE INTO journal_question_authority_state VALUES(1,NULL,0);
CREATE TABLE IF NOT EXISTS journal_question_authority_scopes (
  bot_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  blocked INTEGER NOT NULL CHECK(blocked IN (0,1))
);
CREATE TABLE IF NOT EXISTS journal_question_grants (
  grant_id TEXT PRIMARY KEY,
  coordinator_bot_id TEXT NOT NULL,
  coordinator_session_id TEXT NOT NULL,
  target_bot_id TEXT NOT NULL,
  target_session_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  revoked INTEGER NOT NULL CHECK(revoked IN (0,1)),
  grant_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_question_grants_coordinator
  ON journal_question_grants(coordinator_session_id,revoked);
CREATE INDEX IF NOT EXISTS journal_question_grants_target
  ON journal_question_grants(target_session_id,revoked);
CREATE TABLE IF NOT EXISTS journal_question_uses (
  grant_id TEXT PRIMARY KEY,
  caller_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  UNIQUE(caller_key,operation_id)
);
`)
}
