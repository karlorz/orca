import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_QUESTIONS_RUNTIME_CAPABILITY,
  type CoordinatorQuestionAnswerOutcome
} from '../../shared/orchestration/questions/coordinator-question-authority'

type SealedQuestionView = {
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
}

type SealedQuestionStatus = {
  itemId: string
  revision: number
  settlement: 'pending' | 'resolved' | 'cancelled' | 'unknown'
  attributedToCoordinator: boolean
  delivery: { state: 'unknown'; reason: 'providerNotProven' }
  providerCompletion: 'unknown'
  revokeGeneration: number
  expiresAt: number
}

type AnswerFileEntry = { questionId: string; optionIds: string[] }

/** An older or remote host has no exact-question surface; there is no fallback to answer through. */
async function requireQuestionCapability(client: RuntimeClient): Promise<void> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (status.result.capabilities?.includes(ORCHESTRATION_QUESTIONS_RUNTIME_CAPABILITY)) {
    return
  }
  throw new RuntimeClientError(
    'incompatible_runtime',
    'This Orca host does not advertise exact-question delegation. This source draft keeps the feature disabled.'
  )
}

function isAnswerEntry(value: unknown): value is AnswerFileEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return (
    Object.keys(record).every((key) => key === 'questionId' || key === 'optionIds') &&
    typeof record.questionId === 'string' &&
    Array.isArray(record.optionIds) &&
    record.optionIds.every((id) => typeof id === 'string')
  )
}

async function readAnswersFile(path: string, cwd: string): Promise<AnswerFileEntry[]> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(resolve(cwd, path), 'utf8'))
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--answers-file could not be read as JSON: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--answers-file holds one entry per question: [{"questionId": "...", "optionIds": ["..."]}].'
    )
  }
  if (!parsed.every(isAnswerEntry)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Each --answers-file entry needs a questionId and an optionIds array.'
    )
  }
  return parsed.map((entry) => ({ questionId: entry.questionId, optionIds: entry.optionIds }))
}

/** The exact target every one of these commands names, so a typo cannot answer another question. */
function exactTarget(flags: Map<string, string | boolean>) {
  return {
    grant: getRequiredStringFlag(flags, 'grant'),
    item: getRequiredStringFlag(flags, 'item'),
    expectedRevision: getRequiredPositive(flags, 'expected-revision'),
    expectedFence: getRequiredPositive(flags, 'expected-fence')
  }
}

function getRequiredPositive(flags: Map<string, string | boolean>, name: string): number {
  const value = getOptionalPositiveIntegerValueFlag(flags, name)
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', `Missing --${name}.`)
  }
  return value
}

function formatQuestionView(view: SealedQuestionView): string {
  return [
    `Question ${view.itemId} (revision ${view.revision}, expires ${new Date(view.expiresAt).toISOString()})`,
    ...view.questions.map((question) => {
      const subsets = question.allowedOptionSubsets.map((subset) => subset.join(' + ')).join(' | ')
      return `  ${question.id}: ${question.question}\n    allowed: ${subsets || 'none'}`
    })
  ].join('\n')
}

function formatOutcome(outcome: CoordinatorQuestionAnswerOutcome): string {
  return [
    `Question ${outcome.itemId}: ${outcome.settlement}`,
    `  host: ${outcome.hostAcceptance}${outcome.replayed ? ' (replayed)' : ''}`,
    `  attributed to this coordinator: ${outcome.attributedToCoordinator ? 'yes' : 'no'}`,
    '  delivery: unknown (Orca records the answer; the provider has not been proven to read it)',
    '  provider completion: unknown'
  ].join('\n')
}

function formatStatus(status: SealedQuestionStatus): string {
  return [
    `Question ${status.itemId} (revision ${status.revision}): ${status.settlement}`,
    `  attributed to this coordinator: ${status.attributedToCoordinator ? 'yes' : 'no'}`,
    '  delivery: unknown (no provider acknowledgement is recorded)',
    '  provider completion: unknown'
  ].join('\n')
}

export const AGENT_QUESTION_HANDLERS: Record<string, CommandHandler> = {
  'agent questions': async ({ flags, client, json }) => {
    await requireQuestionCapability(client)
    const response = await client.call<SealedQuestionView>('orchestration.questions.list', {
      from: getRequiredStringFlag(flags, 'session'),
      grant: getRequiredStringFlag(flags, 'grant')
    })
    printResult(response, json, formatQuestionView)
  },
  'agent answer-question': async ({ flags, client, cwd, json }) => {
    await requireQuestionCapability(client)
    const target = exactTarget(flags)
    const answers = await readAnswersFile(getRequiredStringFlag(flags, 'answers-file'), cwd)
    const response = await client.call<CoordinatorQuestionAnswerOutcome>(
      'orchestration.questions.answer',
      {
        from: getRequiredStringFlag(flags, 'session'),
        ...target,
        operationId: getRequiredStringFlag(flags, 'operation-id'),
        answers
      }
    )
    printResult(response, json, formatOutcome)
  },
  'agent question-status': async ({ flags, client, json }) => {
    await requireQuestionCapability(client)
    const response = await client.call<SealedQuestionStatus>('orchestration.questions.status', {
      from: getRequiredStringFlag(flags, 'session'),
      ...exactTarget(flags)
    })
    printResult(response, json, formatStatus)
  }
}
