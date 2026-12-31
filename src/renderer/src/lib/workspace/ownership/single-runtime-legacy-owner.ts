import type {
  RuntimeOwnerEnvironment,
  RuntimeOwnerStatus
} from '../../../../../shared/runtime-environment-owner'
import { getPairedWebClientEnvironmentId } from '../../../app-shell/platform/paired-web-client-host'

export type SingleRuntimeLegacyOwnerState = {
  settings?: { activeRuntimeEnvironmentId?: string | null } | null
  runtimeEnvironments?: readonly RuntimeOwnerEnvironment[]
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeOwnerStatus>
}

export function getSingleFocusedRuntimeEnvironmentId(
  state: SingleRuntimeLegacyOwnerState
): string | null {
  const webHost = getPairedWebClientEnvironmentId(state)
  if (webHost) {
    return webHost
  }
  const focused = state.settings?.activeRuntimeEnvironmentId?.trim()
  if (!focused) {
    return null
  }
  const saved = state.runtimeEnvironments
  return !saved || (saved.length === 1 && saved[0]?.id.trim() === focused) ? focused : null
}
