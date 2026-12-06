import type { TuiAgent } from './tui-agent'
import type { TuiAgentConfigSource } from './tui-agent-config-types'

export const CODEX_FAMILY_TUI_AGENT_CONFIG_SOURCE: Pick<
  Record<TuiAgent, TuiAgentConfigSource>,
  'codex'
> = {
  codex: {
    detectCmd: 'codex',
    promptInjectionMode: 'argv',
    windowsInputRecordPasteNewline: 'alt-enter',
    preflightTrust: 'codex',
    draftPasteReadySignal: 'codex-composer-prompt',
    draftPasteReadyTimeoutMs: 20_000,
    submitRetryDelayMs: 1200
  }
}
