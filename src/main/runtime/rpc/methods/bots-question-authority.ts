// `bots.questionAuthority.*`: the owner seals one pending question for a bot's own Chat, or revokes
// that seal. An agent's CLI and a teammate's share are refused; only the person's own transport seals.
import { defineMethod, type RpcContext } from '../core'
import { requireReleasedQuestionAuthority } from '../../orchestration/questions/question-authority-release'
import {
  QuestionAuthorityGrantParams,
  QuestionAuthorityReviewParams,
  QuestionAuthorityRevokeParams
} from '../../../../shared/rpc-contract/bots-question-authority-params'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { isPersonCaller } from './orchestration/access/worker-approval-access'
import { ownerOnly } from './bots-caller-gates'
import { actingTeammateOf } from '../../../bots/team-share/bot-share-chats'
import { coordinatorQuestionReview } from '../../../../shared/orchestration/questions/coordinator-question-authority'
import {
  readQuestionItem,
  sealQuestionGrant
} from '../../orchestration/questions/question-authority-seal'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  readLiveQuestionGrantForItem,
  revokeQuestionGrant,
  type CoordinatorQuestionOwnerEvidence
} from '../../orchestration/questions/question-authority-store'

const PERSON_ONLY =
  'Only the owner seals a question for a bot, from Orca or their own phone; an agent never does.'

const NO_EFFECTS = { effectsApplied: false } as const

/** The owner, on a transport that proves a person: the desktop's own IPC, or their paired phone. */
function ownerPerson(context: RpcContext): void {
  requireReleasedQuestionAuthority()
  ownerOnly(context, PERSON_ONLY)
  if (!isPersonCaller(context)) {
    throw new OrchestrationError('question_grant_missing', PERSON_ONLY, NO_EFFECTS)
  }
  // A teammate's share is a person, but not this bot's owner.
  if (actingTeammateOf(context)) {
    throw new OrchestrationError(
      'question_grant_missing',
      'Only the owner seals a question for a bot; a shared teammate answers it in the chat.',
      NO_EFFECTS
    )
  }
  context.runtime.bots.assertEnabled()
}

/** What the person's own transport proved, written with the seal; never read from the request. */
function ownerEvidenceOf(context: RpcContext, reviewedDigest: string): CoordinatorQuestionOwnerEvidence {
  return {
    surface:
      context.caller?.kind === 'desktop'
        ? 'desktop'
        : context.clientKind === 'mobile'
          ? 'paired-mobile'
          : 'paired-window',
    clientKind: context.clientKind ?? null,
    deviceId: context.pairedDeviceId ?? null,
    reviewedDigest,
    reviewedAt: Date.now()
  }
}

const REVIEW = defineMethod({
  name: 'bots.questionAuthority.review',
  permission: 'workspace',
  share: 'not-shared',
  params: QuestionAuthorityReviewParams,
  handler: async (params, context) => {
    ownerPerson(context)
    const record = context.runtime.getOrchestrationDb()
    const item = await readQuestionItem(params.sessionId, params.itemId)
    if (!item) {
      throw new OrchestrationError(
        'question_not_pending',
        `No question ${params.itemId} in chat ${params.sessionId}.`,
        NO_EFFECTS
      )
    }
    const review = coordinatorQuestionReview(item.body)
    const fence = readAgentSessionRecordStore()?.getRecord(params.sessionId)?.currentFence ?? null
    const grant = readLiveQuestionGrantForItem(
      record,
      params.sessionId,
      params.itemId,
      Date.now()
    )
    return {
      itemId: params.itemId,
      revision: item.revision,
      /** The provider fence the seal must name; read from the chat, never from the caller. */
      expectedFence: fence,
      pending: item.body.resolution.state === 'pending',
      questionDigest: review.digest,
      questions: review.questions,
      grant: grant
        ? {
            grantId: grant.grantId,
            expiresAt: grant.expiresAt,
            revokeGeneration: grant.revokeGeneration,
            allowedSubsets: grant.allowedSubsets
          }
        : null
    }
  }
})

const GRANT = defineMethod({
  name: 'bots.questionAuthority.grant',
  permission: 'workspace',
  share: 'not-shared',
  params: QuestionAuthorityGrantParams,
  handler: async (params, context) => {
    ownerPerson(context)
    const grant = await sealQuestionGrant({
      db: context.runtime.getOrchestrationDb(),
      runtime: context.runtime,
      params,
      ownerEvidence: ownerEvidenceOf(context, params.questionDigest),
      now: Date.now()
    })
    return {
      grantId: grant.grantId,
      questionDigest: grant.questionDigest,
      expiresAt: grant.expiresAt,
      revokeGeneration: grant.revokeGeneration
    }
  }
})

const REVOKE = defineMethod({
  name: 'bots.questionAuthority.revoke',
  permission: 'workspace',
  share: 'not-shared',
  params: QuestionAuthorityRevokeParams,
  handler: (params, context) => {
    ownerPerson(context)
    const db = context.runtime.getOrchestrationDb()
    const result = revokeQuestionGrant(db, params.grantId, params.reason ?? null, Date.now())
    if (!result.found) {
      throw new OrchestrationError(
        'question_grant_missing',
        `No question authority ${params.grantId} on this Orca.`,
        NO_EFFECTS
      )
    }
    return {
      grantId: params.grantId,
      revokeGeneration: result.revokeGeneration,
      alreadyRevoked: result.alreadyRevoked
    }
  }
})

export const BOTS_QUESTION_AUTHORITY_METHODS = [REVIEW, GRANT, REVOKE]
