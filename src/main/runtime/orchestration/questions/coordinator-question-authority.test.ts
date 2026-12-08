import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  admitQuestionGrantUse,
  insertQuestionGrant,
  readLiveQuestionGrantForItem,
  readQuestionGrant,
  revokeQuestionGrant,
  type CoordinatorQuestionGrantRow
} from './question-authority-store'
import { requireQuestionGrant } from './question-authority-seal'
import { assertCoordinatorSession } from './question-authority-access'
import {
  coordinatorAnswerCarriesUnsealedInput,
  coordinatorAnswersWithinGrant,
  coordinatorQuestionDigest
} from '../../../../shared/orchestration/questions/coordinator-question-authority'
import type { OrchestrationSessionCaller } from '../addressing/orchestration-caller-identity'
import { createOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { requireReleasedQuestionAuthority } from './question-authority-release'

const directories: string[] = []
const databases: OrchestrationDb[] = []

function fileDb(): OrchestrationDb {
  const directory = mkdtempSync(join(tmpdir(), 'coordinator-question-'))
  directories.push(directory)
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  databases.push(db)
  return db
}

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const NOW = 1_700_000_000_000

const BODY = {
  question: 'Ship the release now?',
  options: [
    { id: 'ship', label: 'Ship it' },
    { id: 'hold', label: 'Hold' }
  ]
}

function grantOf(overrides: Partial<CoordinatorQuestionGrantRow> = {}): CoordinatorQuestionGrantRow {
  return {
    grantId: 'question_grant_1',
    hostScope: 'local',
    coordinatorSessionId: 'session-coordinator',
    coordinatorBotId: 'bot-1',
    coordinatorChatId: 'chat-root',
    targetBotId: 'bot-1',
    targetChatId: 'chat-worker',
    targetSessionId: 'session-worker',
    dispatchId: null,
    taskId: null,
    itemId: 'item_1',
    itemRevision: 2,
    runtimeFence: 4,
    questionDigest: coordinatorQuestionDigest(BODY),
    allowedSubsets: [{ questionId: 'q1', optionIds: ['hold'] }],
    createdAt: NOW,
    expiresAt: NOW + 60_000,
    revokeGeneration: 0,
    revokedAt: null,
    revokedReason: null,
    ownerEvidence: {
      surface: 'desktop',
      clientKind: 'runtime',
      deviceId: null,
      reviewedDigest: coordinatorQuestionDigest(BODY),
      reviewedAt: NOW
    },
    ...overrides
  }
}

describe('question authority grants', () => {
  it('keeps incomplete delegation unavailable', () => {
    expect(() => requireReleasedQuestionAuthority()).toThrow(
      'Exact-question delegation is an incomplete source draft and is unavailable on this host.'
    )
  })

  it('denies everything until an owner seals one exact question', () => {
    const db = fileDb()
    expect(() => requireQuestionGrant(db, 'question_grant_1', NOW)).toThrow(
      /No question authority question_grant_1/
    )
    insertQuestionGrant(db, grantOf())
    expect(requireQuestionGrant(db, 'question_grant_1', NOW).itemId).toBe('item_1')
    // A grant is sealed for one revision and one provider fence, not for the chat in general.
    expect(readLiveQuestionGrantForItem(db, 'session-worker', 'item_2', NOW)).toBeNull()
  })

  it('refuses an answer whose revoke committed first, and keeps the one admitted before it', () => {
    const db = fileDb()
    insertQuestionGrant(db, grantOf())
    const before = admitQuestionGrantUse(db, {
      grantId: 'question_grant_1',
      operationId: 'operation-before',
      itemId: 'item_1',
      itemRevision: 2,
      runtimeFence: 4,
      now: NOW
    })
    expect(before.admitted).toBe(true)
    expect(before.use?.revokeGeneration).toBe(0)
    expect(revokeQuestionGrant(db, 'question_grant_1', 'owner changed their mind', NOW + 1)).toEqual({
      found: true,
      revokeGeneration: 1,
      alreadyRevoked: false
    })
    const after = admitQuestionGrantUse(db, {
      grantId: 'question_grant_1',
      operationId: 'operation-after',
      itemId: 'item_1',
      itemRevision: 2,
      runtimeFence: 4,
      now: NOW + 2
    })
    expect(after.admitted).toBe(false)
    expect(() => requireQuestionGrant(db, 'question_grant_1', NOW + 2)).toThrow(/was revoked/)
    // The generation the first answer acted under stays readable after the revoke.
    expect(
      admitQuestionGrantUse(db, {
        grantId: 'question_grant_1',
        operationId: 'operation-before',
        itemId: 'item_1',
        itemRevision: 2,
        runtimeFence: 4,
        now: NOW + 3
      }).use?.revokeGeneration
    ).toBe(0)
  })

  it('refuses an expired grant and replays one operation id without a second use row', () => {
    const db = fileDb()
    insertQuestionGrant(db, grantOf())
    const first = admitQuestionGrantUse(db, {
      grantId: 'question_grant_1',
      operationId: 'operation-1',
      itemId: 'item_1',
      itemRevision: 2,
      runtimeFence: 4,
      now: NOW
    })
    expect(first).toMatchObject({ admitted: true, replayed: false })
    expect(
      admitQuestionGrantUse(db, {
        grantId: 'question_grant_1',
        operationId: 'operation-1',
        itemId: 'item_1',
        itemRevision: 2,
        runtimeFence: 4,
        now: NOW + 10
      })
    ).toMatchObject({ admitted: true, replayed: true })
    expect(
      admitQuestionGrantUse(db, {
        grantId: 'question_grant_1',
        operationId: 'operation-2',
        itemId: 'item_1',
        itemRevision: 2,
        runtimeFence: 4,
        now: NOW + 60_000
      }).admitted
    ).toBe(false)
    expect(readQuestionGrant(db, 'question_grant_1')?.revokeGeneration).toBe(0)
  })

  it('does not read a grant sealed by another host', () => {
    const db = fileDb()
    db.db
      .prepare(
        `INSERT INTO question_authority_grants (grant_id, host_scope, coordinator_session_id,
           coordinator_bot_id, coordinator_chat_id, target_bot_id, target_chat_id, target_session_id,
           item_id, item_revision, runtime_fence, question_digest, allowed_subsets_json,
           owner_evidence_json, created_at, expires_at)
         VALUES ('question_grant_remote', 'ssh:elsewhere', 's1', 'b1', 'c1', 'b1', 'c2', 's2',
           'item_1', 1, 1, 'digest', '[]', '{}', 0, 9999999999999)`
      )
      .run()
    expect(readQuestionGrant(db, 'question_grant_remote')).toBeNull()
  })
})

describe('the owner’s sealed option subsets', () => {
  const grant = grantOf()

  it('answers only the exact option set the owner allowed', () => {
    expect(coordinatorAnswersWithinGrant(grant, [{ questionId: 'q1', optionIds: ['hold'] }])).toBe(
      true
    )
    expect(coordinatorAnswersWithinGrant(grant, [{ questionId: 'q1', optionIds: ['ship'] }])).toBe(
      false
    )
    expect(
      coordinatorAnswersWithinGrant(grant, [{ questionId: 'q1', optionIds: ['hold', 'ship'] }])
    ).toBe(false)
    expect(coordinatorAnswersWithinGrant(grant, [])).toBe(false)
  })

  it('never treats typed text or host files as a sealed answer', () => {
    expect(
      coordinatorAnswersWithinGrant(grant, [
        { questionId: 'q1', optionIds: ['hold'], other: 'with a caveat' }
      ])
    ).toBe(false)
    expect(
      coordinatorAnswerCarriesUnsealedInput([
        { attachments: ['/tmp/plan.md'] }
      ])
    ).toBe('attachments')
    expect(coordinatorAnswerCarriesUnsealedInput([{ other: 'why' }])).toBe('freeText')
    expect(coordinatorAnswerCarriesUnsealedInput([{}])).toBeNull()
  })

  it('changes the digest when the question or an offered label changes', () => {
    const digest = coordinatorQuestionDigest(BODY)
    expect(coordinatorQuestionDigest({ ...BODY, question: 'Ship it now?' })).not.toBe(digest)
    expect(
      coordinatorQuestionDigest({
        ...BODY,
        options: [
          { id: 'ship', label: 'Ship today' },
          { id: 'hold', label: 'Hold' }
        ]
      })
    ).not.toBe(digest)
    expect(coordinatorQuestionDigest({ ...BODY, freeTextQuestionId: 'q1' })).not.toBe(digest)
  })
})

describe('who may answer a sealed question', () => {
  const noBots = { bots: { list: (): never[] => [] } }

  it('refuses a call with no session on this host, which is every person’s CLI', () => {
    expect(() => assertCoordinatorSession(undefined, grantOf(), noBots)).toThrow(
      /Only an Orca agent session/
    )
  })

  it('refuses a session of another bot, even with the right grant id', () => {
    const sessionId = createOrcaSessionId(() => '3540ecf3-47c3-4876-b825-81bf5d6b3595')
    const caller: OrchestrationSessionCaller = {
      sessionId,
      orcaSessionId: sessionId,
      workspaceId: 'workspace-other',
      address: 'orca_session_id:session-coordinator',
      terminalHandle: null,
      paneKey: null
    }
    expect(() =>
      assertCoordinatorSession(caller, grantOf({ coordinatorSessionId: sessionId }), noBots)
    ).toThrow(
      /not one of the coordinator bot bot-1/
    )
  })
})
