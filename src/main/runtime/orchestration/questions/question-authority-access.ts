/** Who may answer a sealed question, checked against what the host itself can prove: the caller's
 *  own session lineage, the target's, and the journal item as it stands right now. */
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller,
  type OrchestrationSessionCaller
} from '../addressing/orchestration-caller-identity'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { BotController } from '../../../bots/bot-controller'
import { createChatOrcaSessionIdResolver } from '../addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../addressing/session-lineage/structured-session-lineage'
import { structuredWorkerHostScope } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { coordinatorQuestionDigest } from '../../../../shared/orchestration/questions/coordinator-question-authority'
import type { CoordinatorQuestionGrantRow } from './question-authority-store'
import { readQuestionItem, type PendingQuestionItem } from './question-authority-seal'

const NO_EFFECTS = { effectsApplied: false } as const

function refuse(code: string, message: string): OrchestrationError {
  return new OrchestrationError(code, message, NO_EFFECTS)
}

export type CoordinatorQuestionTarget = {
  grant: CoordinatorQuestionGrantRow
  /** The journal item as it stands, read after every identity check. */
  item: PendingQuestionItem
  targetRecord: AgentSessionConversationView
}

/**
 * The coordinator's own session, refused unless it is the lineage the owner sealed. Nothing a caller
 * declares can widen this: the grant names the chat, and the transport names the session.
 */
export function assertCoordinatorSession(
  caller: OrchestrationEntryCaller | undefined,
  grant: CoordinatorQuestionGrantRow,
  runtime: { bots: Pick<BotController, 'list'> }
): OrchestrationSessionCaller {
  const session = sessionCallerOf(caller)
  if (!session) {
    throw refuse(
      'question_grant_lineage_mismatch',
      'Only an Orca agent session can answer a sealed question; a paired Orca has no session here.'
    )
  }
  if (session.sessionId !== grant.coordinatorSessionId) {
    const store = readAgentSessionRecordStore()
    const root = store ? createChatOrcaSessionIdResolver(store)(session.sessionId) : null
    if (root === null || root !== grant.coordinatorChatId) {
      throw refuse(
        'question_grant_lineage_mismatch',
        `This session is not the coordinator chat ${grant.coordinatorChatId} the owner sealed this question for.`
      )
    }
  }
  if (botOfSession(runtime.bots, session.sessionId)?.id !== grant.coordinatorBotId) {
    throw refuse(
      'question_grant_lineage_mismatch',
      `This session is not one of the coordinator bot ${grant.coordinatorBotId}'s chats.`
    )
  }
  return session
}

/**
 * The exact target: the grant's own bot, chat and session, still local, still pending, at the sealed
 * revision, fence and question digest. Each mismatch is its own refusal, so a caller can tell them apart.
 */
export async function assertCoordinatorQuestionTarget(input: {
  runtime: Pick<OrcaRuntimeService, 'bots'>
  grant: CoordinatorQuestionGrantRow
  itemId: string
  expectedRevision: number
  expectedFence: number
}): Promise<CoordinatorQuestionTarget> {
  const { runtime, grant } = input
  if (input.itemId !== grant.itemId) {
    throw refuse(
      'question_grant_target_mismatch',
      `This authority seals question ${grant.itemId}, not ${input.itemId}.`
    )
  }
  if (input.expectedRevision !== grant.itemRevision) {
    throw refuse(
      'question_grant_stale',
      `This authority seals revision ${grant.itemRevision} of ${grant.itemId}, not ${input.expectedRevision}.`
    )
  }
  if (input.expectedFence !== grant.runtimeFence) {
    throw refuse(
      'question_grant_stale',
      `This authority seals provider fence ${grant.runtimeFence}, not ${input.expectedFence}.`
    )
  }
  const store = readAgentSessionRecordStore()
  const targetRecord = store?.getRecord(grant.targetSessionId) ?? null
  if (!store || !targetRecord) {
    throw refuse(
      'question_unreadable',
      `Orca cannot read chat ${grant.targetSessionId}, so the question was not answered.`
    )
  }
  if (!structuredWorkerHostScope(targetRecord.location)) {
    throw refuse(
      'question_grant_host_mismatch',
      'That chat runs on another host, and a sealed question answers only where Orca can read it.'
    )
  }
  if (botOfSession(runtime.bots, grant.targetSessionId)?.id !== grant.targetBotId) {
    throw refuse(
      'question_grant_target_mismatch',
      `Chat ${grant.targetSessionId} is no longer ${grant.targetBotId}'s.`
    )
  }
  const root = createChatOrcaSessionIdResolver(store)(grant.targetSessionId)
  if (root !== grant.targetChatId) {
    throw refuse(
      'question_grant_target_mismatch',
      `Chat ${grant.targetSessionId} now belongs to ${root}, not ${grant.targetChatId}.`
    )
  }
  if (targetRecord.currentFence !== grant.runtimeFence) {
    throw refuse(
      'question_grant_stale',
      `Chat ${grant.targetSessionId} has moved to provider fence ${targetRecord.currentFence} since the question was sealed.`
    )
  }
  const item = await readQuestionItem(grant.targetSessionId, grant.itemId)
  if (!item) {
    throw refuse(
      'question_not_pending',
      `Question ${grant.itemId} is gone from chat ${grant.targetSessionId}.`
    )
  }
  if (item.body.resolution.state !== 'pending') {
    throw refuse(
      'question_not_pending',
      `Question ${grant.itemId} is already ${item.body.resolution.state}; nothing was answered.`
    )
  }
  if (item.revision !== grant.itemRevision) {
    throw refuse(
      'question_grant_stale',
      `Question ${grant.itemId} is now revision ${item.revision}, not the sealed ${grant.itemRevision}.`
    )
  }
  if (coordinatorQuestionDigest(item.body) !== grant.questionDigest) {
    throw refuse(
      'question_grant_stale',
      'The question text or its offered options changed since the owner reviewed them.'
    )
  }
  return { grant, item, targetRecord }
}
