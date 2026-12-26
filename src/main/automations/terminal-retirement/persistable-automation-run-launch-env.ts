import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/agent-session-resume'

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

export function launchEnvRequiresProtectedRecovery(
  env: Record<string, string> | undefined
): boolean {
  if (!env) {
    return false
  }
  return Object.keys(env).some((key) => CREDENTIAL_ENV_KEY.test(key))
}

/** Persist launch env without plaintext credential values; empty when nothing safe remains. */
export function persistableAutomationRunLaunchEnv(
  env: Record<string, string> | undefined
): Record<string, string> {
  if (!env) {
    return {}
  }
  const cleaned: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (CREDENTIAL_ENV_KEY.test(key)) {
      continue
    }
    cleaned[key] = value
  }
  return cleaned
}

const CREDENTIAL_ARG =
  /--(?:api[-_]?key|token|secret|password|credential)\b|(?:^|\s)[A-Za-z_][A-Za-z0-9_]*=/i

export function launchArgsRequireProtectedRecovery(args: string): boolean {
  return CREDENTIAL_ARG.test(args)
}

export function persistableAutomationRunLaunchConfig(
  config: SleepingAgentLaunchConfig
): SleepingAgentLaunchConfig | null {
  if (launchArgsRequireProtectedRecovery(config.agentArgs)) {
    return null
  }
  const env = config.agentEnv ?? {}
  if (launchEnvRequiresProtectedRecovery(env)) {
    return null
  }
  if (Object.keys(env).some((key) => !PERSISTABLE_LAUNCH_ENV_KEYS.has(key))) {
    return null
  }
  const agentEnv: Record<string, string> = {}
  for (const key of PERSISTABLE_LAUNCH_ENV_KEYS) {
    const value = env[key]
    if (value !== undefined) {
      agentEnv[key] = value
    }
  }
  return { ...config, agentEnv }
}
