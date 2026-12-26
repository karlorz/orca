const CREDENTIAL_ENV_KEY =
  /(?:^|_)(API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)(?:_|$)/i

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
