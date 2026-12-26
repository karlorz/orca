import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

const CREDENTIAL_ENV_KEY =
  /(?:^|_)(API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)(?:_|$)/i

const PERSISTABLE_LAUNCH_ENV_KEYS = new Set([
  'TERM',
  'TERM_PROGRAM',
  'COLORTERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'CLAUDE_CODE_ENTRYPOINT'
])

/** Conservative non-credential resume capability flags; provider recipe owns resume selectors. */
const PERSISTABLE_LAUNCH_ARG_FLAGS = new Set(['--model', '--effort'])
const SAFE_ARG_VALUE = /^[A-Za-z0-9._:@%+,/-]+$/

function persistableAgentArgs(args: string): string | null {
  if (!args.trim()) {
    return ''
  }
  const parsed = tokenizeStartupCommand(args.trim(), 'posix')
  if (!parsed.ok) {
    return null
  }
  for (const span of parsed.spans) {
    if (span.divergesFromShell || span.shellExpands || span.unquotedShellSyntax) {
      return null
    }
  }
  const out: string[] = []
  for (let i = 0; i < parsed.tokens.length; i += 1) {
    const token = parsed.tokens[i]!
    if (token.startsWith('--') && token.includes('=')) {
      const eq = token.indexOf('=')
      const flag = token.slice(0, eq)
      const value = token.slice(eq + 1)
      if (!PERSISTABLE_LAUNCH_ARG_FLAGS.has(flag) || !SAFE_ARG_VALUE.test(value)) {
        return null
      }
      out.push(`${flag}=${value}`)
      continue
    }
    if (token.startsWith('-')) {
      if (!PERSISTABLE_LAUNCH_ARG_FLAGS.has(token)) {
        return null
      }
      const value = parsed.tokens[i + 1]
      if (value === undefined || !SAFE_ARG_VALUE.test(value) || value.startsWith('-')) {
        return null
      }
      out.push(token, value)
      i += 1
      continue
    }
    return null
  }
  return out.join(' ')
}

/**
 * Sole launch-config persistence policy for run history (archive uses only this strict wrapper).
 * Guarantee: returns null when credential-named env keys, non-allowlisted env keys, shell syntax,
 * expansions, assignments, or non-allowlisted flags (`--model`/`--effort` only) appear. Never persists
 * `agentCommand` overrides, positional prompt/extra tokens, `ompResumeFilePath`, or `forkParentSessionId`.
 * Resume reconstructs provider-specific resume argv from `providerSession` via `getAgentResumeArgv`
 * and shell-quotes tokens through `quoteStartupArg`. Not a claim that arbitrary CLI args are safe.
 */
export function persistableAutomationRunLaunchConfig(
  config: SleepingAgentLaunchConfig
): SleepingAgentLaunchConfig | null {
  const env = config.agentEnv ?? {}
  for (const key of Object.keys(env)) {
    if (CREDENTIAL_ENV_KEY.test(key) || !PERSISTABLE_LAUNCH_ENV_KEYS.has(key)) {
      return null
    }
  }
  const agentArgs = persistableAgentArgs(config.agentArgs)
  if (agentArgs === null) {
    return null
  }
  const agentEnv: Record<string, string> = {}
  for (const key of PERSISTABLE_LAUNCH_ENV_KEYS) {
    const value = env[key]
    if (value !== undefined) {
      agentEnv[key] = value
    }
  }
  return { agentArgs, agentEnv }
}
