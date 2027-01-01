import { journalDomainPublicCursor } from '../context-epochs/journal-domain-context-replacement'
import { runJournalSqlCommand } from './journal-sql-command-dispatch'
import type { JournalForkStages } from '../forks/journal-fork-stages'
import { journalForkStageHeld } from '../forks/journal-fork-stage-state'
import { beginJournalRequestEvents } from '../request-failures/journal-writer-request-events'
import { readJournalDomainWaitingCardCount } from '../queued-messages/journal-domain-queue-revision'
import type Database from '../../../sqlite/sync-database'

import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'

/** Every command decides against current rows at its position on the sole writer. */
export class JournalSqlCommand {
  constructor(
    private readonly db: Database.Database,
    private readonly stateDirectory: string,
    private readonly forks?: JournalForkStages
  ) {}

  async apply(command: JournalWriterCommand, now: number): Promise<JournalWriterCommit> {
    const finish = beginJournalRequestEvents(this.db, command.facts?.stopSettle)
    try {
      if (command.operation.kind === 'fork-install' && !command.forkInstall) {
        throw new Error('fork install requires a completed private stage')
      }
      if (!command.forkInstall && journalForkStageHeld(this.db, command.target.sessionId)) {
        throw new Error('fork stage owns this child journal')
      }
      const inputTarget = command.target
      const preHead = this.readCutHead(inputTarget.sessionId)
      // journalDomainPublicCursor reads current context_boundary: compute prePublic before command run.
      const prePublic = preHead
        ? journalDomainPublicCursor(
            this.db,
            { sessionId: inputTarget.sessionId, epoch: preHead.epoch },
            preHead.lastSequence
          )
        : null
      const installation = command.forkInstall
      if (installation) {
        if (!this.forks) {
          throw new Error('fork installation requires its live writer owner')
        }
        command = this.forks.install(command, installation)
      }
      const result = await runJournalSqlCommand(this.db, this.stateDirectory, command, now)
      const commit = installation
        ? {
            ...result,
            queueWaitingCount:
              result.queueWaitingCount ??
              readJournalDomainWaitingCardCount(
                this.db,
                command.target.sessionId,
                command.target.epoch
              ),
            forkInstalled: {
              epoch: command.target.epoch,
              boundary:
                installation.lastItemId === null
                  ? { kind: 'start' as const }
                  : { kind: 'item' as const, itemId: installation.lastItemId }
            }
          }
        : result
      const requestEvents = finish()
      const postHead = this.readCutHead(command.target.sessionId)
      const postPublic = postHead
        ? journalDomainPublicCursor(
            this.db,
            { sessionId: inputTarget.sessionId, epoch: postHead.epoch },
            postHead.lastSequence
          )
        : null
      // Compare pre-cut against its own public mapping and post-cut against commit.cursor: a normal
      // before < after advance inside one physical and public epoch has crossedEpoch === false.
      const crossedEpoch =
        installation !== undefined ||
        commit.forkInstalled !== undefined ||
        preHead === null ||
        postHead === null ||
        prePublic === null ||
        postPublic === null ||
        preHead?.epoch !== inputTarget.epoch ||
        preHead?.epoch !== postHead?.epoch ||
        preHead?.contextBoundary !== postHead?.contextBoundary ||
        (postHead !== null && preHead !== null && postHead.lastSequence < preHead.lastSequence) ||
        commit.cursor.sequence !== postHead?.lastSequence ||
        (postPublic !== null && commit.cursor.epoch !== postPublic.epoch) ||
        (prePublic !== null && commit.cursor.epoch !== prePublic.epoch)
      return {
        ...commit,
        committedSpan: {
          sessionId: inputTarget.sessionId,
          ownerToken: inputTarget.ownerToken,
          physicalEpochBefore: preHead?.epoch ?? inputTarget.epoch,
          physicalEpochAfter: postHead?.epoch ?? command.target.epoch,
          publicEpochBefore: prePublic?.epoch ?? '',
          publicEpochAfter: commit.cursor.epoch,
          beforeSequence: preHead?.lastSequence ?? -1,
          afterSequence: postHead?.lastSequence ?? -1,
          publicBeforeSequence: prePublic?.sequence ?? -1,
          publicAfterSequence: commit.cursor.sequence,
          contextBoundaryBefore: preHead?.contextBoundary ?? -1,
          contextBoundaryAfter: postHead?.contextBoundary ?? -1,
          crossedEpoch
        },
        requestEvents:
          command.operation.kind === 'epoch-replace' ||
          command.operation.kind === 'context-rewind' ||
          command.operation.kind === 'rewind-cut'
            ? []
            : requestEvents
      }
    } finally {
      finish()
    }
  }

  /** Physical journal_chat_state head row inside this command's transaction/savepoint (null if absent). */
  private readCutHead(sessionId: string) {
    const row = this.db
      .prepare('SELECT epoch,last_sequence,context_boundary FROM journal_chat_state WHERE session_id=?')
      .get(sessionId)
    if (!row || row.epoch === null || row.epoch === undefined) {
      return null
    }
    return {
      epoch: String(row.epoch),
      lastSequence: Number(row.last_sequence),
      contextBoundary: Number(row.context_boundary)
    }
  }
}
