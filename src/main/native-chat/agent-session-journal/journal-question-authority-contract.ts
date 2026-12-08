import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const identity = () =>
  z.strictObject({
    botId: z.string().min(1),
    chatId: z.string().min(1),
    sessionId: z.string().min(1),
    fence: z.int().nonnegative(),
    scopeGeneration: z.int().nonnegative(),
    recordDigest: z.string().min(1)
  })

export const journalQuestionGrantSchema = lazyZodSchema(() =>
  z.strictObject({
    grantId: z.string().min(1),
    installationId: z.string().min(1),
    writerGeneration: z.int().positive(),
    coordinator: identity(),
    target: identity(),
    epoch: z.string().min(1),
    itemId: z.string().min(1),
    revision: z.int().positive(),
    questionDigest: z.string().min(1),
    allowedSubsets: z
      .array(
        z.strictObject({
          questionId: z.string().min(1),
          optionIds: z.array(z.string().min(1)).min(1).max(64)
        })
      )
      .min(1)
      .max(64),
    ownerReview: z.strictObject({
      callerKey: z.string().min(1),
      reviewedAt: z.int().nonnegative()
    }),
    expiresAt: z.int().positive(),
    taskId: z.null(),
    dispatchId: z.null()
  })
)

export type JournalQuestionGrant = z.infer<typeof journalQuestionGrantSchema>

export type JournalQuestionAuthorityEffect =
  | { kind: 'issue'; grant: JournalQuestionGrant }
  | { kind: 'revoke'; grantId: string; expectedGeneration: number }
  | {
      kind: 'invalidate'
      scope: { kind: 'bot'; botId: string } | { kind: 'session'; sessionId: string }
    }

export type JournalQuestionAuthorityResult = {
  kind: 'question-authority'
  generation: number
}

/** Host transport/read authorization precedes this internal command; public ports remain closed. */
export type JournalDelegatedQuestionAnswer = {
  grantId: string
  generation: number
  installationId: string
  coordinator: { botId: string; chatId: string; sessionId: string }
  target: { botId: string; chatId: string; sessionId: string }
  operationId: string
}
