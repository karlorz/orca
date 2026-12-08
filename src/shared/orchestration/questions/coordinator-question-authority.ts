// Exact-question coordinator authority: an owner seals one pending question, its offered options and
// the option subsets a coordinator chat may submit. Nothing here infers eligibility; a grant names
// exactly what was reviewed, and anything outside it fails closed.
import { sha256 } from '../../hashing/sha256'
import type { AgentJournalQuestionItem } from '../../agent-session/journal/agent-session-journal-types'
import { agentSessionPromptQuestions } from '../../agent-session/requests/prompts/agent-session-question-answer'

/** This host can read and answer a sealed question for a coordinator; older hosts refuse the surface. */
export const ORCHESTRATION_QUESTIONS_RUNTIME_CAPABILITY = 'orchestration.questions.v1' as const

/** A local resolver, as approvals already record one; a journal row naming it was answered here. */
export const ORCHESTRATION_QUESTION_CALLER_PREFIX = 'trusted-local:orchestration:question:'

/** Answered by a coordinator session under an owner-sealed grant, never by a person's own click. */
export const ORCHESTRATION_COORDINATOR_QUESTION_CALLER_PREFIX = `${ORCHESTRATION_QUESTION_CALLER_PREFIX}coordinator:`

/** The journal's `resolvedBy` for one grant's answer, so a settlement can be attributed to it. */
export function coordinatorQuestionCallerKey(grantId: string): string {
  return `${ORCHESTRATION_COORDINATOR_QUESTION_CALLER_PREFIX}${grantId}`
}

/** Only the host that runs the question may seal or answer it. */
export const COORDINATOR_QUESTION_HOST_SCOPE = 'local' as const

/** How long an unrenewed grant stays usable; the owner may seal a shorter one. */
export const COORDINATOR_QUESTION_GRANT_MAX_TTL_MS = 24 * 60 * 60 * 1000

/** A coordinator may answer only the questions one owner review covered. */
export const COORDINATOR_QUESTION_GRANT_MAX_QUESTIONS = 4

/** Every option subset the owner allowed for one question, exactly as reviewed. */
export type CoordinatorQuestionAllowedSubset = {
  questionId: string
  /** Offered option ids; sorted and de-duplicated, so a stored subset has one spelling. */
  optionIds: readonly string[]
}

/** What the owner reviewed and what the coordinator may submit, for one pending journal item. */
export type CoordinatorQuestionGrant = {
  grantId: string
  hostScope: typeof COORDINATOR_QUESTION_HOST_SCOPE
  /** The coordinator chat lineage that may answer, as the host resolved it. */
  coordinatorSessionId: string
  coordinatorBotId: string
  coordinatorChatId: string
  /** The bot, chat and session whose question this grant answers. */
  targetBotId: string
  targetChatId: string
  targetSessionId: string
  /** Present only when the question was raised by a real Dispatch. */
  dispatchId: string | null
  taskId: string | null
  itemId: string
  itemRevision: number
  runtimeFence: number
  /** Digest of the exact question text and offered options the owner read. */
  questionDigest: string
  allowedSubsets: readonly CoordinatorQuestionAllowedSubset[]
  createdAt: number
  expiresAt: number
  /** Bumped by every revoke, so an answer states which authority generation it acted under. */
  revokeGeneration: number
  revokedAt: number | null
  revokedReason: string | null
}

/** Why a coordinator call was refused; every one of them leaves the question untouched. */
export const COORDINATOR_QUESTION_REFUSAL_CODES = [
  'question_grant_missing',
  'question_grant_revoked',
  'question_grant_expired',
  'question_grant_host_mismatch',
  'question_grant_target_mismatch',
  'question_grant_lineage_mismatch',
  'question_grant_stale',
  'question_grant_subset_refused',
  'question_not_pending',
  'question_settled_by_other',
  'question_free_text_refused',
  'question_attachment_refused',
  'question_unreadable',
  'questions_unsupported'
] as const
export type CoordinatorQuestionRefusalCode = (typeof COORDINATOR_QUESTION_REFUSAL_CODES)[number]

/** What the host can prove about one answer, each fact stated on its own. */
export type CoordinatorQuestionAnswerOutcome = {
  itemId: string
  /** The journal took the answer (or already held this exact one). */
  hostAcceptance: 'accepted' | 'refused'
  /** The journal's own resolution for the item. */
  settlement: 'resolved' | 'pending' | 'cancelled' | 'unknown'
  /** Whether the journal attributes that settlement to this grant's coordinator. */
  attributedToCoordinator: boolean
  /** V1 holds no provider acknowledgement, so delivery is always unproven here. */
  delivery: { state: 'unknown'; reason: 'providerNotProven' }
  /** A settled item never proves the provider finished the turn that asked. */
  providerCompletion: 'unknown'
  /** The authority generation this answer acted under. */
  revokeGeneration: number
  /** True when this call replayed an answer the host already held. */
  replayed: boolean
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value ?? null)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`).join(',')}}`
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The exact question the owner read: its text, whether it takes several picks, its offered options in
 * order, and whether the provider also takes a typed answer. A provider that rewrites any of these
 * produces a different digest, so a grant for the old text cannot answer the new one.
 */
export function coordinatorQuestionDigest(
  body: Pick<
    AgentJournalQuestionItem,
    'question' | 'options' | 'questions' | 'freeTextQuestionId' | 'freeTextInput'
  >
): string {
  const questions = agentSessionPromptQuestions(body).map((question) => ({
    id: question.id,
    question: question.question,
    multiSelect: question.multiSelect,
    header: question.header,
    options: question.options.map((option) => ({
      id: option.id,
      label: option.label,
      description: option.description,
      preview: option.preview,
      intent: option.intent
    })),
    skippable: question.skippable,
    freeTextQuestionId: question.freeTextQuestionId,
    freeTextInput: question.freeTextInput
  }))
  return hex(sha256(new TextEncoder().encode(canonicalize({ kind: 'question', questions }))))
}

/** One spelling of an option subset: sorted and de-duplicated. */
export function normalizeOptionSubset(optionIds: readonly string[]): string[] {
  return [...new Set(optionIds)].sort()
}

function sameSubset(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** The subset an answer picks for one question, or null when it also carries text or files. */
function pickedSubset(
  answer: { optionIds: readonly string[]; other?: string; attachments?: readonly string[] } | undefined
): string[] | null {
  if (!answer || answer.other !== undefined || (answer.attachments?.length ?? 0) > 0) {
    return null
  }
  return normalizeOptionSubset(answer.optionIds)
}

/**
 * Whether the answers stay inside what the owner sealed: every question must have a reviewed subset,
 * and each answer must pick exactly one of them. Typed text and files are never sealed in V1.
 */
export function coordinatorAnswersWithinGrant(
  grant: Pick<CoordinatorQuestionGrant, 'allowedSubsets'>,
  answers: readonly {
    questionId: string
    optionIds: readonly string[]
    other?: string
    attachments?: readonly string[]
  }[]
): boolean {
  if (answers.length === 0) {
    return false
  }
  const seen = new Set<string>()
  for (const answer of answers) {
    if (seen.has(answer.questionId)) {
      return false
    }
    seen.add(answer.questionId)
    const picked = pickedSubset(answer)
    const allowed = grant.allowedSubsets.filter(
      (subset) => subset.questionId === answer.questionId
    )
    if (picked === null || allowed.length === 0) {
      return false
    }
    if (!allowed.some((subset) => sameSubset(subset.optionIds, picked))) {
      return false
    }
  }
  return true
}

/** Whether an answer carries anything the owner did not read: typed text or host files. */
export function coordinatorAnswerCarriesUnsealedInput(
  answers: readonly { other?: string; attachments?: readonly string[] }[]
): 'freeText' | 'attachments' | null {
  if (answers.some((answer) => (answer.attachments?.length ?? 0) > 0)) {
    return 'attachments'
  }
  return answers.some((answer) => answer.other !== undefined) ? 'freeText' : null
}

/** The questions a sealed grant covers, for the owner's review and the coordinator's list. */
export function coordinatorQuestionReview(
  body: Pick<
    AgentJournalQuestionItem,
    'question' | 'options' | 'questions' | 'freeTextQuestionId' | 'freeTextInput'
  >
): {
  questions: readonly {
    id: string
    question: string
    multiSelect: boolean
    options: readonly { id: string; label: string }[]
    takesFreeText: boolean
  }[]
  digest: string
} {
  return {
    digest: coordinatorQuestionDigest(body),
    questions: agentSessionPromptQuestions(body).map((question) => ({
      id: question.id,
      question: question.question,
      multiSelect: question.multiSelect,
      options: question.options.map((option) => ({ id: option.id, label: option.label })),
      takesFreeText: question.freeTextQuestionId !== undefined
    }))
  }
}

/** Whether a grant still admits an answer at `now`: sealed, unrevoked and unexpired. */
export function coordinatorQuestionGrantIsLive(
  grant: Pick<CoordinatorQuestionGrant, 'revokedAt' | 'expiresAt'>,
  now: number
): boolean {
  return grant.revokedAt === null && grant.expiresAt > now
}
