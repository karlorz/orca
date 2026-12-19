import { selectWslHostsServing } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { type SidebarHostOption, sidebarHostSemantics } from '../controls/sidebar-host-options'
import { selectEphemeralVmHostLifecycles } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'

type HostLabelOverrides = ReadonlyMap<ExecutionHostId, string>

type HostOptionsCache = {
  repos: readonly Repo[]
  sshTargetLabels: AppState['sshTargetLabels']
  sshConnectionStates: AppState['sshConnectionStates']
  settings: AppState['settings']
  runtimeEnvironments: AppState['runtimeEnvironments']
  runtimeStatusByEnvironmentId: RuntimeStatuses
  hostLabelOverrides: HostLabelOverrides
  wslHostStatuses: AppState['wslHostStatuses']
  wslHostsEnabled: boolean
  wslHostServerFilesMissing: boolean
  ephemeralVmHosts: ReturnType<typeof selectEphemeralVmHostLifecycles>
}

export function createSidebarHostOptionsSelector(
  build: (args: HostOptionsCache) => SidebarHostOption[]
) {
  let prev: HostOptionsCache | undefined
  let result: SidebarHostOption[] = []
  return (
    state: AppState,
    statuses: RuntimeStatuses,
    repos: readonly Repo[],
    settings: AppState['settings'],
    hostLabelOverrides: HostLabelOverrides
  ): SidebarHostOption[] => {
    const wslHostsEnabled = selectWslHostsServing(state)
    const wslHostServerFilesMissing = state.wslHostServerFiles === 'missing'
    const ephemeralVmHosts = selectEphemeralVmHostLifecycles(state)
    if (
      prev &&
      prev.repos === repos &&
      prev.sshTargetLabels === state.sshTargetLabels &&
      prev.sshConnectionStates === state.sshConnectionStates &&
      prev.settings === settings &&
      prev.runtimeStatusByEnvironmentId === statuses &&
      prev.runtimeEnvironments === state.runtimeEnvironments &&
      prev.hostLabelOverrides === hostLabelOverrides &&
      prev.wslHostStatuses === state.wslHostStatuses &&
      prev.wslHostsEnabled === wslHostsEnabled &&
      prev.wslHostServerFilesMissing === wslHostServerFilesMissing &&
      prev.ephemeralVmHosts === ephemeralVmHosts
    ) {
      return result
    }
    prev = {
      repos,
      sshTargetLabels: state.sshTargetLabels,
      sshConnectionStates: state.sshConnectionStates,
      settings,
      runtimeEnvironments: state.runtimeEnvironments,
      runtimeStatusByEnvironmentId: statuses,
      hostLabelOverrides,
      wslHostStatuses: state.wslHostStatuses,
      wslHostsEnabled,
      wslHostServerFilesMissing,
      ephemeralVmHosts
    }
    const next = build(prev)
    if (!persistedUIValuesEqual(result.map(sidebarHostSemantics), next.map(sidebarHostSemantics))) {
      result = next
    }
    return result
  }
}
