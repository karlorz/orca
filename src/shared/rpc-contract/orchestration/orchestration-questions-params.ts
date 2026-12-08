import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'
import { Identifier } from '../structured-agent-session/structured-agent-session-identifiers'
import { COORDINATOR_QUESTION_GRANT_MAX_QUESTIONS } from '../../orchestration/questions/coordinator-question-authority'

/** Offered option ids; a whole answer stays small enough to read in a review card. */
const MAX_ANSWER_OPTIONS = 64

const QuestionOptionId = Identifier('Invalid option id', 1024)

/** One question's picks. Typed text and host files are never sealed, so neither is accepted here. */
export const CoordinatorQuestionAnswerParams = lazyZodSchema(() =>
  z
    .object({
      questionId: Identifier('Invalid question id', 1024),
      optionIds: z.array(QuestionOptionId).min(1).max(MAX_ANSWER_OPTIONS)
    })
    .strict()
)

/** The coordinator's own view of a sealed question: what the owner allowed, never who may answer. */
export const OrchestrationQuestionsListParams = lazyZodSchema(() =>
  z
    .object({
      from: OptionalString,
      grant: requiredString('Missing --grant')
    })
    .strict()
)

/** An answer, fenced to the exact revision and provider the owner sealed. */
export const OrchestrationQuestionsAnswerParams = lazyZodSchema(() =>
  z
    .object({
      from: OptionalString,
      grant: requiredString('Missing --grant'),
      item: requiredString('Missing --item'),
      expectedRevision: z.number().int().positive(),
      expectedFence: z.number().int().positive(),
      operationId: Identifier('Invalid operation id'),
      answers: z
        .array(CoordinatorQuestionAnswerParams)
        .min(1)
        .max(COORDINATOR_QUESTION_GRANT_MAX_QUESTIONS)
    })
    .strict()
)

/** The same exact target as an answer, for a read that changes nothing. */
export const OrchestrationQuestionsStatusParams = lazyZodSchema(() =>
  z
    .object({
      from: OptionalString,
      grant: requiredString('Missing --grant'),
      item: requiredString('Missing --item'),
      expectedRevision: z.number().int().positive(),
      expectedFence: z.number().int().positive()
    })
    .strict()
)

export type OrchestrationQuestionsListParamsShape = z.infer<typeof OrchestrationQuestionsListParams>
export type OrchestrationQuestionsAnswerParamsShape = z.infer<
  typeof OrchestrationQuestionsAnswerParams
>
export type OrchestrationQuestionsStatusParamsShape = z.infer<
  typeof OrchestrationQuestionsStatusParams
>
