import type { JournalSqlLaneGuard } from '../database/journal-sql-database'
import type { JournalRequestEvent } from '../request-failures/journal-request-failure'
import type { JournalOpenRecoveryResult } from './journal-sql-open-command'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterEffectResult } from '../journal-writer-effects'
import type { JournalGoalAttachmentSnapshot } from './journal-goal-attachment-inverse'
import type { UsageLimitContinueIdentity } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type {
  AgentJournalRenderItem,
  AgentJournalAcceptanceReceipt
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import type { JournalSqlAcceptedInputs } from '../submissions/journal-sql-accepted-inputs'
import { SENT_SESSION_REQUEST_PRESENTATION } from '../../../../shared/native-chat/transcript/events/sent-session-request'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'

export type JournalPromptDispatch = {
  clientMessageId: string
  queuedMessageId?: string
  state: 'pending' | 'accepted' | 'rejected' | 'unknown'
}

export type JournalWriterPublication = {
  resetPrompts?: true
  promptDispatches?: JournalPromptDispatch[]
  /** Whole in the writer; the copy posted to main is bounded (history catch-up messages are `journalPreviewSkeleton`s), so read bodies from the journal. */
  items: AgentJournalRenderItem[]
  insertedItemIds?: string[]
  cards: QueuedMessageRow[]
  insertedCardIds?: string[]
  receipts: AgentJournalAcceptanceReceipt[]
  removedItemIds?: string[]
  invalidatedItemIds?: string[]
  placements?: { messageId: string; position: number }[]
  acceptedInputs?: JournalSqlAcceptedInputs
  editDeadline?: number | null
  referencedUploads?: string[]
}

export function journalPlanWrite(
  item: AgentJournalRenderItem,
  epoch: string
): NonNullable<JournalWriterCommit['planWrite']> {
  return {
    epoch,
    turnItemId: item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : null,
    revision: `${item.itemId}:${item.revision}`,
    running: item.body.kind === 'tool-call' && item.body.state === 'running'
  }
}

export type JournalWriterCommit = {
  planWrite?: {
    epoch: string
    turnItemId: string | null
    revision: string
    running: boolean
  }
  forkInstalled?: { epoch: string; boundary: { kind: 'start' } | { kind: 'item'; itemId: string } }
  openRecovery?: JournalOpenRecoveryResult
  requestEvents?: JournalRequestEvent[]
  publication?: JournalWriterPublication
  cursor: AgentJournalCursor
  /**
   * Pre/post physical and public head positions around this command inside its savepoint. beforeSequence
   * and publicBeforeSequence map preHead with pre-command context boundary; afterSequence maps postHead
   * (equal to commit.cursor.sequence unless crossedEpoch). Trustworthy only after outer batch COMMIT is
   * acknowledged to the caller; crossedEpoch flags any physical/public epoch or context boundary change,
   * fork install, sequence regression or commit cursor mismatch so callers fail closed.
   */
  committedSpan?: JournalCommittedSpan
  inputChanged: boolean
  queueRevision?: string
  queueWaitingCount?: number
  keys: { collection: string; key: unknown; deleted: boolean }[]
  items: (
    | { itemId: string; deleted: true; revision: number }
    | { itemId: string; deleted: false; revision: number; sequence: number; sequenceIndex: number }
  )[]
  /** First presence before this command changed a submission key; captures ignore older cursors. */
  inputKeys: [string, boolean][]
  effects: JournalWriterEffectResult[]
  /** The command's receipt was written in its transaction; absent when it rolled back or wrote none. */
  receiptWritten?: true
  /** The operation's own serializable answer (a cursor, card, update or move result). */
  value?: unknown
  /** The host adopts this copy of its goal attachment proofs after COMMIT. */
  goals?: JournalGoalAttachmentSnapshot
  /** The host adopts its staged stopped-cut withdrawal only when the writer applied it. */
  withdrewCut?: UsageLimitContinueIdentity
}

export type JournalCommittedSpan = {
  sessionId: string
  ownerToken: string
  physicalEpochBefore: string
  physicalEpochAfter: string
  publicEpochBefore: string
  publicEpochAfter: string
  beforeSequence: number
  afterSequence: number
  publicBeforeSequence: number
  publicAfterSequence: number
  contextBoundaryBefore: number
  contextBoundaryAfter: number
  crossedEpoch: boolean
}

/**
 * Operation-local capture callbacks for one write chain. beginWrite runs once per SqlJournalAppends.write
 * call before lane admission; recordCommit runs once per committed writer round after writer.write
 * resolves (multi-round automatic submissions call recordCommit per round). Callbacks must be synchronous
 * and nonthrowing; throws invalidate laneToken guard and call invalidate.
 */
export type JournalCommitCapture = {
  readonly laneToken?: JournalSqlLaneGuard
  beginWrite: () => void
  recordCommit: (commit: JournalWriterCommit) => void
  /** Marks this operation's provenance permanently invalid (and invalidates laneToken's guard). */
  invalidate: (reason: string) => void
}

/**
 * Pure exact tiling check: every non-empty span [beforeSequence+1, afterSequence] must tile the integer
 * sequence interval (fromSequence, toSequence] contiguously with no gap or overlap, and every span must
 * belong to sessionId/ownerToken, have crossedEpoch === false, one physical/public epoch and one context
 * boundary, matching physical/public sequences and publicEpochBefore === publicEpochAfter === publicEpoch.
 * Zero-width spans (before === after) write no sequence and must lie inside [fromSequence, toSequence].
 * Pure and nonthrowing on malformed field values.
 */
export function journalOwnSpansCoverSequence(
  spans: readonly JournalCommittedSpan[],
  sessionId: string,
  ownerToken: string,
  fromSequence: number,
  toSequence: number,
  publicEpoch: string
): boolean {
  if (
    !Number.isSafeInteger(fromSequence) ||
    !Number.isSafeInteger(toSequence) ||
    fromSequence < 0 ||
    toSequence < fromSequence ||
    toSequence >= Number.MAX_SAFE_INTEGER ||
    publicEpoch.length === 0
  ) {
    return false
  }
  const intervals: Array<{ lo: number; hi: number }> = []
  for (const span of spans) {
    if (
      span.sessionId !== sessionId ||
      span.ownerToken !== ownerToken ||
      span.crossedEpoch ||
      span.physicalEpochBefore !== span.physicalEpochAfter ||
      span.physicalEpochBefore.length === 0 ||
      span.contextBoundaryBefore !== span.contextBoundaryAfter ||
      span.contextBoundaryBefore < 0 ||
      span.publicEpochBefore !== span.publicEpochAfter ||
      span.publicEpochBefore !== publicEpoch ||
      span.beforeSequence !== span.publicBeforeSequence ||
      span.afterSequence !== span.publicAfterSequence ||
      !Number.isSafeInteger(span.beforeSequence) ||
      !Number.isSafeInteger(span.afterSequence) ||
      span.afterSequence < span.beforeSequence ||
      span.beforeSequence < fromSequence ||
      span.afterSequence > toSequence
    ) {
      return false
    }
    if (span.afterSequence > span.beforeSequence) {
      intervals.push({ lo: span.beforeSequence + 1, hi: span.afterSequence })
    }
  }
  intervals.sort((a, b) => a.lo - b.lo || a.hi - b.hi)
  let expected = fromSequence + 1
  for (const interval of intervals) {
    if (interval.lo !== expected || interval.hi < interval.lo) {
      return false
    }
    expected = interval.hi + 1
  }
  return expected === toSequence + 1
}

const sentRequestItemPrefix = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: `${SENT_SESSION_REQUEST_PRESENTATION}:`
})

/** The transcript needs this creation fact even though no agent work changed. */
export function isDisplayOnlySentRequest(commit: JournalWriterCommit): boolean {
  const publication = commit.publication
  const item = publication?.items[0]
  return (
    !commit.inputChanged &&
    !commit.openRecovery &&
    !commit.forkInstalled &&
    !commit.requestEvents?.length &&
    commit.items.length === 1 &&
    publication?.items.length === 1 &&
    publication.insertedItemIds?.length === 1 &&
    item?.body.kind === 'status' &&
    item.body.presentation === SENT_SESSION_REQUEST_PRESENTATION &&
    item.itemId.startsWith(sentRequestItemPrefix)
  )
}
