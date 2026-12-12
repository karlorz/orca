import { describe, expect, it, vi } from 'vitest'
import { resolveAgentResumeLaunchTarget } from './agent-resume-launch-target'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { resolveRuntimeHostReportedPlatform } from './agent-resume-launch-target'

vi.mock('@/lib/workspace/creation/new-workspace', () => ({ CLIENT_PLATFORM: 'win32' }))

it.each([
  ['cmd', null, 'cmd', '"resume" "session-id"'],
  ['powershell', null, 'powershell', "'resume' 'session-id'"],
  ['powershell', 'cmd.exe', 'cmd', '"resume" "session-id"']
] as const)(
  'quotes the cold resume for %s with tab override %s',
  (globalShell, tabShell, shell, suffix) => {
    const target = resolveAgentResumeLaunchTarget({
      projectRuntime: undefined,
      connectionId: null,
      executionHostId: 'local',
      worktreePath: 'C:\\repo',
      terminalWindowsShell: globalShell,
      tabShellOverride: tabShell
    })
    expect(target).toMatchObject({ platform: 'win32', shell })
    const startup = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'session-id' },
      cmdOverrides: {},
      ...target
    })
    expect(startup?.launchCommand).toMatch(
      new RegExp(`${suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
    )
  }
)

describe('resolveRuntimeHostReportedPlatform', () => {
  it('reads a paired machine’s relayed WSL host as Linux before its status arrives', () => {
    const relayed = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows-pc',
      hostEnvironmentId: 'wsl-ubuntu'
    })
    expect(resolveRuntimeHostReportedPlatform(new Map(), toRuntimeExecutionHostId(relayed))).toBe(
      'linux'
    )
    expect(
      resolveRuntimeHostReportedPlatform(new Map(), toRuntimeExecutionHostId('windows-pc'))
    ).toBeNull()
  })
})
