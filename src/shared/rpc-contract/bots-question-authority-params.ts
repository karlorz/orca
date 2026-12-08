import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { Identifier } from './structured-agent-session/structured-agent-session-identifiers'
import { OptionalPositiveInt, OptionalString, requiredString } from './rpc-param-primitives'
import { COORDINATOR_QUESTION_GRANT_MAX_QUESTIONS } from '../orchestration/questions/coordinator-question-authority'

const MAX_ANSWER_OPTIONS = 64

/** One question's allowed option subset, exactly as the owner picked it in the review card. */
const AllowedSubset = lazyZodSchema(() =>
  z
    .object({
      questionId: Identifier('Invalid question id', 1024),
      optionIds: z
        .array(Identifier('Invalid option id', 1024))
        .min(1)
        .max(MAX_ANSWER_OPTIONS)
    })
    .strict()
)

/** The pending question a person reads before sealing anything about it. */
export const QuestionAuthorityReviewParams = lazyZodSchema(() =>
  z
    .object({
      botId: requiredString('Missing --bot'),
      chatId: Identifier('Invalid chat id'),
      sessionId: Identifier('Invalid session id'),
      itemId: Identifier('Invalid item id')
    })
    .strict()
)

/** What the owner sealed: one exact pending item, its digest and the subsets a coordinator may submit. */
export const QuestionAuthorityGrantParams = lazyZodSchema(() =>
  z
    .object({
      botId: requiredString('Missing --bot'),
      chatId: Identifier('Invalid chat id'),
      sessionId: Identifier('Invalid session id'),
      itemId: Identifier('Invalid item id'),
      expectedRevision: z.number().int().positive(),
      expectedFence: z.number().int().positive(),
      /** The digest the review card showed; a mismatch means the question changed under it. */
      questionDigest: Identifier('Invalid question digest'),
      allowedSubsets: z
        .array(AllowedSubset)
        .min(1)
        .max(COORDINATOR_QUESTION_GRANT_MAX_QUESTIONS),
      /** Shorter than the default maximum, never longer. */
      ttlMs: OptionalPositiveInt
    })
    .strict()
)

export const QuestionAuthorityRevokeParams = lazyZodSchema(() =>
  z
    .object({
      grantId: requiredString('Missing --grant'),
      reason: OptionalString
    })
    .strict()
)

export type QuestionAuthorityReviewParamsShape = z.infer<typeof QuestionAuthorityReviewParams>
export type QuestionAuthorityGrantParamsShape = z.infer<typeof QuestionAuthorityGrantParams>
export type QuestionAuthorityRevokeParamsShape = z.infer<typeof QuestionAuthorityRevokeParams>
