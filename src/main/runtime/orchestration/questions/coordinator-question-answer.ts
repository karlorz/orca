/** A coordinator's answer to one owner-sealed question. It goes through the chat's ordinary prompt
 *  response, so the journal, its fence and its receipt stay the only record of who answered what. */
import { requireReleasedQuestionAuthority } from './question-authority-release'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  agentSessionPromptQuestions,
  type AgentSessionQuestionAnswer,
  isValidAgentSessionQuestionAnswers
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  coordinatorAnswerCarriesUnsealedInput,
  coordinatorAnswersWithinGrant,
  coordinatorQuestionCallerKey,
  type CoordinatorQuestionAnswerOutcome
} from '../../../../shared/orchestration/questions/coordinator-question-authority'
import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import type { CoordinatorQuestionGrantRow } from './question-authority-store'
import { admitQuestionGrantUse, readQuestionGrant } from './question-authority-store'
import {
  assertCoordinatorQuestionTarget,
  assertCoordinatorSession
} from './question-authority-access'
import { readQuestionItem, requireQuestionGrant } from './question-authority-seal'

const NO_EFFECTS = { effectsApplied: false } as const

function refuse(code: string, message: string): OrchestrationError {
  return new OrchestrationError(code, message, NO_EFFECTS)
}

type CoordinatorAnswerInput = Pick<AgentSessionQuestionAnswer, 'questionId' | 'other'> & {
  optionIds: readonly string[]
  attachments?: readonly string[]
}

function assertSealedAnswers(
  grant: CoordinatorQuestionGrantRow,
  answers: readonly CoordinatorAnswerInput[]
): void {
  const unsealed = coordinatorAnswerCarriesUnsealedInput(answers)
  if (unsealed === 'attachments') {
    throw refuse(
      'question_attachment_refused',
      'A sealed question takes offered options only; files stay with the person.'
    )
  }
  if (unsealed === 'freeText') {
    throw refuse(
      'question_free_text_refused',
      'A sealed question takes offered options only; typed answers stay with the person.'
    )
  }
  if (!coordinatorAnswersWithinGrant(grant, answers)) {
    throw refuse(
      'question_grant_subset_refused',
      'Those answers are not one of the option sets the owner allowed for this question.'
    )
  }
}

/** The questions a grant covers, with the options the owner left open, for a coordinator to read. */
export function coordinatorQuestionView(
  grant: CoordinatorQuestionGrantRow,
  item: Awaited<ReturnType<typeof readQuestionItem>>
): {
  itemId: string
  revision: number
  questionDigest: string
  questions: readonly {
    id: string
    question: string
    multiSelect: boolean
    allowedOptionSubsets: readonly (readonly string[])[]
  }[]
  expiresAt: number
  revokeGeneration: number
} | null {
  if (!item) {
    return null
  }
  return {
    itemId: grant.itemId,
    revision: item.revision,
    questionDigest: grant.questionDigest,
    questions: agentSessionPromptQuestions(item.body).map((question) => ({
      id: question.id,
      question: question.question,
      multiSelect: question.multiSelect,
      allowedOptionSubsets: grant.allowedSubsets
        .filter((subset) => subset.questionId === question.id)
        .map((subset) => subset.optionIds)
    })),
    expiresAt: grant.expiresAt,
    revokeGeneration: grant.revokeGeneration
  }
}

export async function answerCoordinatorQuestion(input: {
  db: OrchestrationDb
  runtime: Pick<OrcaRuntimeService, 'bots'>
  caller: OrchestrationEntryCaller | undefined
  grantId: string
  itemId: string
  expectedRevision: number
  expectedFence: number
  operationId: string
  answers: readonly CoordinatorAnswerInput[]
  now: number
}): Promise<CoordinatorQuestionAnswerOutcome> {
  requireReleasedQuestionAuthority()
  const grant = requireQuestionGrant(input.db, input.grantId, input.now)
  assertCoordinatorSession(input.caller, grant, input.runtime)
  const target = await assertCoordinatorQuestionTarget({
    runtime: input.runtime,
    grant,
    itemId: input.itemId,
    expectedRevision: input.expectedRevision,
    expectedFence: input.expectedFence
  })
  assertSealedAnswers(grant, input.answers)
  const questions = agentSessionPromptQuestions(target.item.body)
  const answers: AgentSessionQuestionAnswer[] = input.answers.map((answer) => ({
    questionId: answer.questionId,
    optionIds: [...answer.optionIds]
  }))
  if (!isValidAgentSessionQuestionAnswers(questions, answers)) {
    throw refuse(
      'question_grant_subset_refused',
      'Those answers do not answer every question this item asks as offered.'
    )
  }
  const admitted = admitQuestionGrantUse(input.db, {
    grantId: grant.grantId,
    operationId: input.operationId,
    itemId: grant.itemId,
    itemRevision: grant.itemRevision,
    runtimeFence: grant.runtimeFence,
    now: input.now
  })
  if (!admitted.admitted || !admitted.use) {
    // The revoke landed first: say which rule closed it, from the row as it stands now.
    const current = readQuestionGrant(input.db, grant.grantId)
    if (current?.revokedAt !== null) {
      throw refuse(
        'question_grant_revoked',
        `Question authority ${grant.grantId} was revoked before this answer.`
      )
    }
    throw refuse(
      'question_grant_expired',
      `Question authority ${grant.grantId} expired before this answer.`
    )
  }
  const callerKey = coordinatorQuestionCallerKey(grant.grantId)
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw refuse(
      'question_unreadable',
      'No chat host is running on this Orca, so the question was not answered.'
    )
  }
  if (admitted.replayed) {
    // The operation already ran; report what the journal holds rather than answer twice.
    const settled = await readQuestionItem(grant.targetSessionId, grant.itemId)
    return outcomeOf(settled?.body.resolution, callerKey, grant, true)
  }
  const fields = {
    itemId: grant.itemId,
    expectedRevision: grant.itemRevision,
    answers
  }
  const result = await host.respondToPrompt(
    { callerKey },
    {
      envelope: {
        sessionId: grant.targetSessionId,
        clientOperationId: input.operationId,
        expectedRuntimeFence: grant.runtimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.respondTo:question',
          sessionId: grant.targetSessionId,
          fields
        })
      },
      kind: 'question',
      itemId: grant.itemId,
      expectedRevision: grant.itemRevision,
      answers
    }
  )
  if (!result.ok) {
    // Answered meanwhile by the person or another call: not this call's refusal.
    const now = await readQuestionItem(grant.targetSessionId, grant.itemId).catch(() => null)
    if (now && now.body.resolution.state !== 'pending') {
      return outcomeOf(now.body.resolution, callerKey, grant, false)
    }
    throw refuse(
      'question_not_pending',
      `Chat ${grant.targetSessionId} did not take the answer to ${grant.itemId}: ${result.refusal.message}`
    )
  }
  // A same-answer settlement already on record also succeeds; it is this grant's only if recorded so.
  return outcomeOf(result.value.resolution, callerKey, grant, result.replayed)
}

function outcomeOf(
  resolution:
    | { state: 'pending' | 'resolved' | 'cancelled'; resolvedBy: string | null }
    | undefined,
  callerKey: string,
  grant: CoordinatorQuestionGrantRow,
  replayed: boolean
): CoordinatorQuestionAnswerOutcome {
  const state = resolution?.state ?? 'unknown'
  const attributed = resolution?.resolvedBy === callerKey
  if (state === 'resolved' && !attributed) {
    throw refuse(
      'question_settled_by_other',
      `Question ${grant.itemId} was already settled by ${resolution?.resolvedBy ?? 'another caller'}; this answer is not attributed to the coordinator.`
    )
  }
  return {
    itemId: grant.itemId,
    hostAcceptance: state === 'resolved' ? 'accepted' : 'refused',
    settlement: state,
    attributedToCoordinator: attributed,
    delivery: { state: 'unknown', reason: 'providerNotProven' },
    providerCompletion: 'unknown',
    revokeGeneration: grant.revokeGeneration,
    replayed
  }
}

/** What the journal holds for a sealed item, without answering anything. */
export async function readCoordinatorQuestionStatus(input: {
  db: OrchestrationDb
  runtime: Pick<OrcaRuntimeService, 'bots'>
  caller: OrchestrationEntryCaller | undefined
  grantId: string
  itemId: string
  expectedRevision: number
  expectedFence: number
  now: number
}): Promise<{
  itemId: string
  revision: number
  settlement: 'pending' | 'resolved' | 'cancelled' | 'unknown'
  attributedToCoordinator: boolean
  delivery: { state: 'unknown'; reason: 'providerNotProven' }
  providerCompletion: 'unknown'
  revokeGeneration: number
  expiresAt: number
}> {
  const grant = requireQuestionGrant(input.db, input.grantId, input.now)
  assertCoordinatorSession(input.caller, grant, input.runtime)
  const target = await assertCoordinatorQuestionTarget({
    runtime: input.runtime,
    grant,
    itemId: input.itemId,
    expectedRevision: input.expectedRevision,
    expectedFence: input.expectedFence
  })
  const resolution = target.item.body.resolution
  return {
    itemId: grant.itemId,
    revision: target.item.revision,
    settlement: resolution.state,
    attributedToCoordinator: resolution.resolvedBy === coordinatorQuestionCallerKey(grant.grantId),
    delivery: { state: 'unknown', reason: 'providerNotProven' },
    providerCompletion: 'unknown',
    revokeGeneration: grant.revokeGeneration,
    expiresAt: grant.expiresAt
  }
}
