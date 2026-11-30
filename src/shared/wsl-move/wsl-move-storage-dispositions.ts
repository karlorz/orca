import { moveDisposition, notApplicableDisposition } from './wsl-move-dispositions'
import type { WslMoveFieldDisposition } from './wsl-move-dispositions'

export {
  LOCAL_STORAGE_MODULE_DISPOSITIONS,
  SQLITE_SCHEMA_FILE_DATABASES
} from './wsl-move-storage-census'

const tables = (
  database: string,
  names: readonly string[],
  row: WslMoveFieldDisposition
): [string, WslMoveFieldDisposition][] => names.map((name) => [`${database}.${name}`, row])

/** Tables by `<database>.<table>`. Migration copies (`*_new`, `*_v35`) sit with what they rebuild. */
export const SQLITE_TABLE_DISPOSITIONS: Record<string, WslMoveFieldDisposition> =
  Object.fromEntries([
    ...tables(
      'agent-session-journal',
      [
        'agent_session_records',
        'agent_session_operations',
        'agent_session_tabs',
        'agent_session_store_meta',
        'agent_session_retired_claim_keys',
        'agent_session_command_receipts',
        'agent_session_attachment_claims',
        'agent_session_attachment_sweeps',
        'journal_imports',
        'journal_outcomes',
        'journal_outcome_epochs',
        'journal_outcome_generations',
        'journal_repairs',
        'journal_rows',
        'journal_sessions',
        'journal_set_aside',
        'queued_messages'
      ],
      notApplicableDisposition(
        52,
        'Native chat journal: chats stay local on the desktop (owner decision C), never moved.'
      )
    ),
    ...tables('orchestration', ['worker_dispatches', 'worker_terminal_resources'], {
      disposition: 'rewrite-desktop',
      item: 53,
      note: "worktree_id of a settled local dispatch becomes the host's id; a live one holds the store until it settles. Chat and federated workers and JSON receipts stay as written."
    }),
    ...tables(
      'orchestration',
      ['remote_dispatch_attachments'],
      notApplicableDisposition(
        53,
        'What this computer told a remote home as its worker; that home reaches this runtime, which does not serve the host ids.'
      )
    ),
    ...tables(
      'orchestration',
      ['federated_dispatches', 'federation_relay_items'],
      notApplicableDisposition(53, "Another host's worktree ids and relayed messages.")
    ),
    ...tables(
      'orchestration',
      ['dispatch_contexts', 'runs', 'tasks', 'run_coordinator_handles', 'coordinator_runs'],
      notApplicableDisposition(
        53,
        'Handles, pane keys (tab and leaf ids are kept) and the host scope a process ran in, which stays true of it.'
      )
    ),
    ...tables(
      'orchestration',
      [
        'worker_terminal_archives',
        'worker_terminal_archives_v39',
        'decision_gates',
        'deliveries',
        'deliveries_new',
        'deliveries_v35',
        'messages',
        'messages_new',
        'question_threads',
        'remote_questions',
        'attempt_observation_facts',
        'structured_pointer_operations',
        'structured_mail_sends'
      ],
      notApplicableDisposition(53, 'Keyed by run, task, dispatch, message or handle ids.')
    ),
    ...tables(
      'orchestration',
      [
        'mutation_receipts',
        'mutation_receipt_ledger',
        'mutation_caller_identities',
        'legacy_adoptions',
        'legacy_compatibility_principals',
        'legacy_mail_receipts',
        'legacy_operation_receipts',
        'removed_orchestration_work',
        'removed_orchestration_work_coverage',
        'orchestration_maintenance'
      ],
      notApplicableDisposition(
        53,
        'Idempotency receipts (a replay returns the bytes first answered) and when maintenance last ran.'
      )
    ),
    ...tables(
      'orchestration',
      ['won'],
      notApplicableDisposition(53, "Not a table: the census reads it from migrate.ts's comment.")
    ),
    ...tables('profile-state', ['profile_state_documents'], {
      disposition: 'per-field',
      item: 1,
      note: 'Holds PersistedState itself.'
    }),
    ...tables('profile-state', ['profile_state_meta'], notApplicableDisposition(62)),
    ...tables(
      'own-mobile-relay-security',
      [
        'operator_account',
        'access_sessions',
        'relay_grants',
        'device_credentials',
        'operator_sessions',
        'refresh_tokens',
        'host_key_expiry',
        'audit_events'
      ],
      notApplicableDisposition(62, 'Profile-global relay credentials and audit history stay local.')
    ),
    ...tables(
      'profile-state',
      ['${PROFILE_STATE_AUTOMATION_RUNS_TABLE}'],
      moveDisposition(19, { note: 'PersistedState.automationRuns.' })
    ),
    ...tables(
      'profile-state',
      ['${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}'],
      notApplicableDisposition(19, 'Bookkeeping for automationRuns.')
    ),
    ...tables(
      'ai-vault-search',
      ['files', 'messages', 'messages_fts', 'messages_vocab', 'meta', 'sessions'],
      notApplicableDisposition(57, 'AI Vault search index; rebuilt from transcripts.')
    ),
    ...tables(
      'ai-vault-search-staging',
      ['messages'],
      notApplicableDisposition(57, 'Read-local search staging; deleted when its connection closes.')
    ),
    ...tables(
      'ai-vault-parse-cache',
      ['meta', 'rows', 'scope_cwds'],
      notApplicableDisposition(57, 'Session History parse cache; rebuilt from transcripts.')
    ),
    ...tables(
      'browser-cookie-import',
      ['${IMPORT_SCOPE_TABLE}'],
      notApplicableDisposition(58, 'Cookie import staging; the partition is bound, not copied.')
    ),
    ...tables(
      'pi-branch-import',
      ['entries'],
      notApplicableDisposition(52, 'Operation-local Pi import scratch, outside workspace state.')
    ),
    ...tables(
      'test-fixture',
      [
        'backfill_state',
        'cookies',
        'message',
        'part',
        'project',
        'session',
        'session_message',
        'session_v2'
      ],
      notApplicableDisposition(56, "A third-party agent's own database, inside the distro.")
    )
  ])
