import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const AGENT_QUESTION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'questions'],
    summary: 'Inspect an owner-reviewed question (disabled source draft)',
    usage: 'orca agent questions --session <orca-session-id> --grant <grant-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'grant'],
    notes: [
      '--session is the coordinator chat the owner sealed the question for: `orca_session_id:<id>` from `orca agent list`. The host proves that session from its own records, so a name here cannot claim another chat.',
      '--grant is the `question_grant_…` id the owner sealed in Orca after reading the question. A grant covers exactly one pending question: its text, its offered options and the option sets the owner allowed.',
      'Nothing here grants anything. A question the owner has not sealed, a grant for another question, an expired or revoked grant, and a question that already moved on all refuse.',
      'Typed answers and attached files are never sealed in this version; only offered options can be answered.'
    ],
    examples: [
      'orca agent questions --session orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --grant question_grant_9f2c --json'
    ]
  },
  {
    path: ['agent', 'answer-question'],
    summary: 'Submit reviewed options (disabled source draft)',
    usage:
      'orca agent answer-question --session <orca-session-id> --grant <grant-id> --item <journal-item-id> --expected-revision <n> --expected-fence <n> --operation-id <timestamped-operation-id> --answers-file <path> [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'session',
      'grant',
      'item',
      'expected-revision',
      'expected-fence',
      'operation-id',
      'answers-file'
    ],
    notes: [
      '--answers-file holds one entry per question: `[{"questionId": "q1", "optionIds": ["a"]}]`. Each entry must pick one of the option sets the owner allowed; anything else refuses.',
      '--item, --expected-revision and --expected-fence name the exact question the grant sealed. Any mismatch refuses, so a stale coordinator cannot answer a question that changed under it.',
      '--operation-id is the answer\'s identity: rerun the same id after a lost reply and the host replays what it recorded instead of answering twice. A new id on an already-answered question is refused.',
      'The reply states each fact on its own: whether the host took the answer, what the journal now holds, whether the journal attributes it to this coordinator, and that delivery to the agent and the agent\'s completion are both unproven.',
      'Revoking the grant before the answer lands refuses it; an answer the journal already committed is never retracted by a later revoke.'
    ],
    examples: [
      'orca agent answer-question --session orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --grant question_grant_9f2c --item item_7f21 --expected-revision 2 --expected-fence 4 --operation-id 1796688000000-0d6f3f0e6b0d4b8e9d4c3f2a1b0c9d8e --answers-file answers.json --json'
    ]
  },
  {
    path: ['agent', 'question-status'],
    summary: 'Read delegated-answer status (disabled source draft)',
    usage:
      'orca agent question-status --session <orca-session-id> --grant <grant-id> --item <journal-item-id> --expected-revision <n> --expected-fence <n> [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'session',
      'grant',
      'item',
      'expected-revision',
      'expected-fence'
    ],
    notes: [
      'The same exact target as `orca agent answer-question`, for a coordinator that lost the reply.',
      'A resolved question never proves the agent finished the turn that asked: provider completion stays unknown, and delivery stays unknown because no provider acknowledgement is recorded.',
      'pending means nothing has answered it yet; a settlement by the person or another caller shows attributed to this coordinator as no.'
    ],
    examples: [
      'orca agent question-status --session orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --grant question_grant_9f2c --item item_7f21 --expected-revision 2 --expected-fence 4 --json'
    ]
  }
]
