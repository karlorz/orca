import { notApplicableDisposition, type WslMoveFieldDisposition } from './wsl-move-dispositions'

/** Census tests require a disposition for each renderer module using localStorage. */
export const LOCAL_STORAGE_MODULE_DISPOSITIONS: Record<string, WslMoveFieldDisposition> = {
  'src/renderer/src/lib/files/search/quick-open-file-history.ts': {
    disposition: 'rewrite-desktop',
    item: 42
  },
  'src/renderer/src/components/editor/notebook/kernel/ipynb-kernel-store.ts': {
    disposition: 'rewrite-desktop',
    item: 43
  },
  'src/renderer/src/lib/agent-session/launch/structured-agent-session-launch-persistence.ts':
    notApplicableDisposition(
      44,
      'Chats stay local on the desktop (owner decision C), so their launch records stay as written.'
    ),
  'src/renderer/src/components/editor/view-mode/file-view-preference-storage.ts': {
    disposition: 'rewrite-desktop',
    item: 72,
    note: 'CSV column widths and PDF scale, keyed by worktree id, runtime and file path.'
  },
  'src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-journal.ts':
    notApplicableDisposition(45, 'Keyed by session id.'),
  'src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-storage.ts':
    notApplicableDisposition(45, 'Keyed by session id.'),
  'src/renderer/src/components/native-chat/session/structured/delivery/structured-agent-session-legacy-outbox.ts':
    notApplicableDisposition(45, 'Keyed by session id.'),
  'src/renderer/src/lib/workspace/persistence/wsl-move-renderer-store-rewrites.ts':
    notApplicableDisposition(
      62,
      "The mover's own record of which renderer rewrites landed; keyed by move id."
    ),
  'src/renderer/src/lib/workspace/persistence/wsl-drive-unc-renderer-store-rewrites.ts':
    notApplicableDisposition(
      62,
      "A Windows-drive conversion's own record of which renderer rewrites landed; keyed by its id."
    ),
  'src/renderer/src/store/workspace-layout/frames/desktop-created-server-tabs.ts':
    notApplicableDisposition(
      60,
      'Tabs this desktop created in a paired server workspace, keyed by that server; a local or WSL project has none.'
    ),
  'src/renderer/src/store/slices/worktrees/session/worktree-visit-recency.ts':
    notApplicableDisposition(
      32,
      'Web client only; the desktop keeps visit recency in the session.'
    ),
  ...Object.fromEntries(
    [
      'src/renderer/src/components/browser-pane/annotate/markup-tools/use-markup-draw-hint.ts',
      'src/renderer/src/components/feature-tips/FeatureTipsModal.tsx',
      'src/renderer/src/components/feature-wall/setup/agent-capabilities/BrowserUseSkillSetupCard.tsx',
      'src/renderer/src/components/feature-wall/completion/feature-wall-completion-persistence.ts',
      'src/renderer/src/components/floating-terminal/geometry/floating-terminal-panel-bounds.ts',
      'src/renderer/src/components/floating-terminal/state/floating-terminal-panel-view-state.ts',
      'src/renderer/src/components/floating-terminal/trigger/floating-terminal-trigger-position.ts',
      'src/renderer/src/components/floating-terminal/orchestration/use-floating-terminal-orchestration-dismissal.ts',
      'src/renderer/src/components/github-project/column-widths.ts',
      'src/renderer/src/components/github-project/columns.ts',
      'src/renderer/src/components/github-project/roadmap-zoom-preference.ts',
      'src/renderer/src/components/task-page/jira/listing/jira-linked-view-storage.ts',
      'src/renderer/src/components/task-page/jira/listing/jira-list-columns.ts',
      'src/renderer/src/components/task-page/jira/creation/jira-prompt-templates.ts',
      'src/renderer/src/components/task-page/jira/listing/jira-view-mode-storage.ts',
      'src/renderer/src/components/onboarding/landing/landing-preflight-dismissal.ts',
      'src/renderer/src/components/task-page/linear/filters/linear-issue-view-storage.ts',
      'src/renderer/src/components/native-chat/surfaces/integration/NativeChatStructuredSession.test-harness.tsx',
      'src/renderer/src/components/onboarding/onboarding-feature-setup.ts',
      'src/renderer/src/components/pet/PetOverlay.tsx',
      'src/renderer/src/components/right-sidebar/ai-vault/scope/ai-vault-view-options-persistence.ts',
      'src/renderer/src/components/right-sidebar/checks-panel/comments/pr-comment-presentation.ts',
      'src/renderer/src/components/settings/browser/use/BrowserUsePane.tsx',
      'src/renderer/src/components/settings/developer-permissions/local-network-connection-history.ts',
      'src/renderer/src/components/skills/setup/linear-agent-skill-runtime.ts',
      'src/renderer/src/components/skills/setup/LinearAgentSkillSetupPrompt.tsx',
      'src/renderer/src/components/sidebar/chrome/mobile-sidebar-onboarding-badge.ts',
      'src/renderer/src/components/maintenance/terminal-daemon/SeveredTerminalDaemonBanner.tsx',
      'src/renderer/src/components/sidebar/chrome/SidebarToolbar.tsx',
      'src/renderer/src/components/task-page/jira/boards/task-page-jira-board-column-order.ts',
      'src/renderer/src/components/terminal-pane/render-health/diagnostics/terminal-freeze-breadcrumbs.ts',
      'src/renderer/src/components/terminal-pane/render-health/terminal-render-desync-trigger.ts',
      'src/renderer/src/components/terminal-pane/diagnostics/startup/terminal-startup-timing.ts',
      'src/renderer/src/components/unexpected-signout/UnexpectedSignoutCard.tsx',
      'src/renderer/src/lib/document-theme.ts',
      'src/renderer/src/diagnostics/telemetry/feature-education-telemetry.ts',
      'src/renderer/src/components/orchestration/setup/orchestration-setup-state.ts',
      'src/renderer/src/lib/notifications/terminal-shortcut-capture-notification.tsx',
      'src/renderer/src/web/preload-api/keybindings/web-keybindings-api.ts',
      'src/renderer/src/web/preload-api/app/web-onboarding-api.ts',
      'src/renderer/src/web/preload-api/preferences/web-preferences-store.ts',
      'src/renderer/src/web/preload-api/preferences/web-settings-api.ts',
      'src/renderer/src/web/preload-api/web-storage.ts',
      'src/renderer/src/web/preload-api/workspaces/web-workspace-session-api.ts',
      'src/renderer/src/web/testing/web-preload-api-test-harness.ts',
      'src/renderer/src/web/runtime/security/web-runtime-credential-source.ts',
      'src/renderer/src/web/pairing/web-runtime-environment.ts',
      'src/shared/settings/default-global-settings.ts'
    ].map((path) => [
      path,
      notApplicableDisposition(62, 'Global preference or web-client storage.')
    ])
  )
}

/** The database each schema file creates tables in; a new schema file fails the census. */
export const SQLITE_SCHEMA_FILE_DATABASES: Record<string, string> = {
  'src/main/runtime/mobile-cloud-relay/own-mobile-relay-security-state-sqlite-schema.ts':
    'own-mobile-relay-security',
  'src/main/ai-vault-search/storage/session-search-query-schema.ts': 'ai-vault-search',
  'src/main/ai-vault-search/storage/session-search-schema.ts': 'ai-vault-search',
  'src/main/ai-vault-search/storage/session-search-write-buffer.ts': 'ai-vault-search-staging',
  'src/main/ai-vault/parse-cache/session-parse-cache-database.ts': 'ai-vault-parse-cache',
  'src/main/ai-vault/parse-cache/session-scope-cwds-table.ts': 'ai-vault-parse-cache',
  'src/main/browser/cookies/staging/browser-cookie-staged-import.ts': 'browser-cookie-import',
  'src/main/native-chat/agent-session-attachments/agent-session-attachment-claims.ts':
    'agent-session-journal',
  'src/main/native-chat/agent-session-journal/writing/command-receipt-schema.ts':
    'agent-session-journal',
  'src/main/native-chat/agent-session-journal/database/journal-database-schema.ts':
    'agent-session-journal',
  'src/main/native-chat/agent-session-journal/outcomes/journal-outcome-format.ts':
    'agent-session-journal',
  'src/main/native-chat/agent-session-journal/history-import/journal-pi-active-branch.ts':
    'pi-branch-import',
  'src/main/native-chat/agent-session-journal/queued-messages/queued-message-schema.ts':
    'agent-session-journal',
  'src/main/persistence/profile-state/database/profile-state-database-schema.ts': 'profile-state',
  'src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate-legacy-contract-storage.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate-role-mailbox-delivery-v34.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate-v13-v30.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate-v2-v12.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate-v35.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate-v39.ts': 'orchestration',
  'src/main/runtime/orchestration/db/schema/migrate.ts': 'orchestration',
  'src/main/runtime/orchestration/db/reset/removed-orchestration-work-store.ts': 'orchestration',
  'src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-capacity.ts':
    'orchestration',
  // Test fixtures that mirror third-party agent and browser databases.
  'src/main/ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture.ts':
    'test-fixture',
  'src/main/ai-vault/scanner-fixtures/session-scanner-test-fixtures.ts': 'test-fixture',
  'src/main/browser/cookies/browser-cookie-import-test-database.ts': 'test-fixture',
  'src/main/codex/history/index/codex-state-db-test-fixture.ts': 'test-fixture',
  'src/main/opencode-usage/opencode-usage-sqlite-fixture.ts': 'test-fixture'
}
