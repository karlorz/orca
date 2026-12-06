import type { TuiAgent } from './tui-agent'
import { getOrcaCliCommandNameForPlatform } from '../../cli/orca-cli-command-name'
import type { TuiAgentConfigSource } from './tui-agent-config-types'

export const CLAUDE_FAMILY_TUI_AGENT_CONFIG_SOURCE: Pick<
  Record<TuiAgent, TuiAgentConfigSource>,
  'claude' | 'claude-agent-teams' | 'codebuddy' | 'openclaude'
> = {
  claude: {
    detectCmd: 'claude',
    promptInjectionMode: 'argv',
    // Why: a trailing `--disallowedTools Agent` or `--debug` default arg would take the prompt as its value (#48072).
    argvPromptSeparator: '--',
    pasteNeedsTypedRequest: true,
    // Native --prefill avoids paste-after-ready races (https://github.com/stablyai/orca/pull/926).
    draftPromptFlag: '--prefill',
    preflightTrust: 'claude',
    // Why: CLAUDE_CODE_DISABLE_TERMINAL_TITLE drops the `✳` title tui-idle waits on (#22655).
    draftPasteReadySignal: 'claude-composer-prompt',
    workerStartReadsComposerMarker: true,
    // Why: Claude decodes CSI-u Ctrl+Enter on local ConPTY; CR made a remapped ctrl+enter act as Enter (#29711).
    ctrlEnterEncoding: 'csi-u'
  },
  'claude-agent-teams': {
    // This launch mode uses Orca’s CLI wrapper rather than a separate agent binary.
    detectCmd: 'orca',
    detectCmdAliases: ['orca-dev', 'orca-ide'],
    // Orca’s always-present shim alone must not report installed Agent Teams without Claude.
    detectRequiredCommands: ['claude'],
    // Windows/WSL use Claude’s in-process fallback, not this native-pane/tmux wrapper.
    detectUnsupportedRuntimes: ['win32', 'wsl'],
    launchCmd: 'orca claude-teams',
    launchCmdByPlatform: {
      linux: `${getOrcaCliCommandNameForPlatform('linux')} claude-teams`,
      win32: `${getOrcaCliCommandNameForPlatform('win32')} claude-teams`
    },
    expectedProcess: 'claude',
    promptInjectionMode: 'stdin-after-start',
    pasteNeedsTypedRequest: true,
    preflightTrust: 'claude',
    draftPasteReadySignal: 'claude-composer-prompt',
    workerStartReadsComposerMarker: true,
    // Why: runs the same Claude binary, so Ctrl+Enter must match `claude`.
    ctrlEnterEncoding: 'csi-u'
  },
  codebuddy: {
    detectCmd: 'codebuddy',
    detectCmdAliases: ['cbc'],
    promptInjectionMode: 'argv'
  },
  openclaude: {
    detectCmd: 'openclaude',
    promptInjectionMode: 'argv',
    draftPromptFlag: '--prefill'
  }
}
