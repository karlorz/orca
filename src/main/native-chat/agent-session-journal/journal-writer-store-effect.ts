import {
  invalidateJournalQuestionSession,
  journalQuestionRecordDigest,
  readJournalQuestionRecord
} from './journal-question-authority'
import { isReadableAgentSessionStoreRecord } from '../../runtime/agent-session/records/agent-session-store-row-rules'
import { decodePersistedAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionStoreRowWrites } from './journal-writer-store-row-changes'
import { writeDeletedChat } from './journal-deleted-chats'
import type Database from '../../sqlite/sync-database'
import { writeAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import type {
  JournalWriterEffect,
  JournalWriterStoreResult,
  JournalWriterCoordinate
} from './journal-writer-effects'
import type { JournalRow } from './durable-rows/journal-row-schema'
import { resolveJournalWriterStoreMutation } from './journal-writer-store-mutation'
import { commitAgentSessionPublicationFence } from '../../runtime/agent-session/agent-session-publication-fence'
import { markJournalChatForgotten } from './journal-forgotten-chats'
import { absorbForgottenJournalLegacyChat } from './database/journal-legacy-compare'
import { forgetJournalConnectorReplies } from './connector-replies/journal-connector-replies'

function invalidateChangedQuestionSessions(
  db: Database.Database,
  records: AgentSessionStoreRowWrites['records']
): void {
  if (records.upsert.length === 0 && records.remove.length === 0) {
    return
  }
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='journal_question_grants'")
      .get()
  ) {
    return
  }
  for (const sessionId of records.remove) {
    invalidateJournalQuestionSession(db, sessionId)
  }
  for (const [sessionId, json] of records.upsert) {
    const held = db
      .prepare(`SELECT 1 FROM journal_question_grants WHERE revoked=0
      AND (coordinator_session_id=? OR target_session_id=?) LIMIT 1`)
      .get(sessionId, sessionId)
    if (!held) {
      continue
    }
    const value: unknown = JSON.parse(json)
    let changed = true
    if (isReadableAgentSessionStoreRecord(sessionId, value)) {
      try {
        changed =
          journalQuestionRecordDigest(readJournalQuestionRecord(db, sessionId)) !==
          journalQuestionRecordDigest(decodePersistedAgentSessionRecord(value).record)
      } catch {
        changed = true
      }
    }
    if (changed) {
      invalidateJournalQuestionSession(db, sessionId)
    }
  }
}

export function applyJournalWriterStoreEffect(
  db: Database.Database,
  effect: Extract<JournalWriterEffect, { kind: 'store' }>,
  rows: readonly (JournalRow | JournalWriterCoordinate)[] = []
): JournalWriterStoreResult {
  const resolved = resolveJournalWriterStoreMutation(
    db,
    effect.mutation.input,
    effect.mutation.at,
    rows
      .flatMap((row) =>
        'planApprovalMode' in row && row.planApprovalMode ? [row.planApprovalMode] : []
      )
      .at(-1),
    effect.mutation.runtime
  )
  const input = effect.mutation.input
  if (input.kind === 'command' && input.command.kind === 'tab-visibility') {
    commitAgentSessionPublicationFence(input.command.writerFence)
  }
  invalidateChangedQuestionSessions(db, resolved.writes.records)
  writeAgentSessionStoreRows(db, resolved.writes)
  const forgotten =
    input.kind === 'command' && resolved.value === true
      ? input.command.kind === 'forget-idle'
        ? [input.command.sessionId]
        : input.command.kind === 'forget-chat'
          ? input.command.sessionIds
          : []
      : []
  for (const sessionId of forgotten) {
    markJournalChatForgotten(db, sessionId)
    absorbForgottenJournalLegacyChat(db, sessionId)
    // Its connector requests are owed an outcome still: the chat no longer has them.
    forgetJournalConnectorReplies(db, sessionId, Date.now())
  }
  if (input.kind === 'command' && input.command.kind === 'forget-chat' && resolved.value === true) {
    // In the deletion's own transaction: nothing can see the records gone without the tombstone.
    const { chatId, sessionIds, conversations } = input.command
    writeDeletedChat(db, { chatId, sessionIds: [...sessionIds], conversations: [...conversations] })
  }
  return {
    kind: 'store',
    disposition: resolved.changed ? 'applied' : 'noop',
    writes: resolved.acknowledged,
    value: resolved.value
  }
}
