/** The coordinator's exact-question surface: read one sealed question, answer it, or read what the
 *  journal now holds. Every call is held to the owner's grant and the caller's own session lineage. */
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { requireReleasedQuestionAuthority } from '../../../../orchestration/questions/question-authority-release'
import type {
  OrchestrationAccessRule,
  OrchestrationAccessRuleInput
} from '../access/orchestration-method-access'
import {
  OrchestrationQuestionsAnswerParams,
  OrchestrationQuestionsListParams,
  OrchestrationQuestionsStatusParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-questions-params'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  answerCoordinatorQuestion,
  coordinatorQuestionView,
  readCoordinatorQuestionStatus
} from '../../../../orchestration/questions/coordinator-question-answer'
import { assertCoordinatorSession } from '../../../../orchestration/questions/question-authority-access'
import {
  readQuestionItem,
  requireQuestionGrant
} from '../../../../orchestration/questions/question-authority-seal'
import type { CoordinatorQuestionGrantRow } from '../../../../orchestration/questions/question-authority-store'

const NO_EFFECTS = { effectsApplied: false } as const

export type CoordinatorQuestionAccess = { grant: CoordinatorQuestionGrantRow }

type SealedQuestionParams = { from?: string; grant: string }

/** The grant, the caller's lineage and the clock, checked before any handler reads the journal. */
const coordinatorQuestionAccess: OrchestrationAccessRule<
  SealedQuestionParams,
  CoordinatorQuestionAccess
> = ({ params, ctx }: OrchestrationAccessRuleInput<SealedQuestionParams>) => {
  requireReleasedQuestionAuthority()
  const grant = requireQuestionGrant(ctx.runtime.getOrchestrationDb(), params.grant, Date.now())
  assertCoordinatorSession(ctx.orchestrationCaller, grant, ctx.runtime)
  return { grant }
}

export const ORCHESTRATION_QUESTION_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.questions.list',
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationQuestionsListParams,
    access: { kind: 'reads', caller: 'from', targets: {}, rule: coordinatorQuestionAccess },
    handler: async (_params, _ctx, access) => {
      const { grant } = access
      const item = await readQuestionItem(grant.targetSessionId, grant.itemId)
      if (!item) {
        throw new OrchestrationError(
          'question_not_pending',
          `Question ${grant.itemId} is gone from chat ${grant.targetSessionId}.`,
          NO_EFFECTS
        )
      }
      if (item.body.resolution.state !== 'pending') {
        throw new OrchestrationError(
          'question_not_pending',
          `Question ${grant.itemId} is already ${item.body.resolution.state}.`,
          NO_EFFECTS
        )
      }
      return coordinatorQuestionView(grant, item)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.questions.answer',
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationQuestionsAnswerParams,
    access: { kind: 'writes', caller: 'from', targets: {}, rule: coordinatorQuestionAccess },
    handler: (params, ctx, access) =>
      answerCoordinatorQuestion({
        db: ctx.runtime.getOrchestrationDb(),
        runtime: ctx.runtime,
        caller: ctx.orchestrationCaller,
        grantId: access.grant.grantId,
        itemId: params.item,
        expectedRevision: params.expectedRevision,
        expectedFence: params.expectedFence,
        operationId: params.operationId,
        answers: params.answers,
        now: Date.now()
      })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.questions.status',
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationQuestionsStatusParams,
    access: { kind: 'reads', caller: 'from', targets: {}, rule: coordinatorQuestionAccess },
    handler: (params, ctx, access) =>
      readCoordinatorQuestionStatus({
        db: ctx.runtime.getOrchestrationDb(),
        runtime: ctx.runtime,
        caller: ctx.orchestrationCaller,
        grantId: access.grant.grantId,
        itemId: params.item,
        expectedRevision: params.expectedRevision,
        expectedFence: params.expectedFence,
        now: Date.now()
      })
  })
]
