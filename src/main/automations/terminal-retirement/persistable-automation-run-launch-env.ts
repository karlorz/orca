import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/agent-session-resume'

const CREDENTIAL_ENV_KEY =
  /(?:^|_)(API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)(?:_|$)/i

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

export function persistableAutomationRunLaunchConfig(
  config: SleepingAgentLaunchConfig
): SleepingAgentLaunchConfig | null {
  if (launchEnvRequiresProtectedRecovery(config.agentEnv)) {
    return null
  }
  return {
    ...config,
    agentEnv: persistableAutomationRunLaunchEnv(config.agentEnv)
  }
}
