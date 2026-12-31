import type { AgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentSessionRecord
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { tuiAgentToAgentKind } from '../../../../../shared/agent-status/identity/agent-kind'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import {
  resolveRuntimeHostReportedPlatform,
  resolveRuntimeHostTerminalWindowsShell,
  resolveSshHostReportedPlatform,
  resolveAgentResumeLaunchTarget
} from '@/lib/agent-session/resume/agent-resume-launch-target'
import type { AgentResumeLaunchTarget } from '@/lib/agent-session/resume/agent-resume-launch-target'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  clientRunsWorkspace,
  runtimeEnvironmentIdUnlessTwin
} from '@/lib/workspace/ownership/resolve-owner'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { resolveResumeLaunchRecipe } from '../../../../../shared/agent-launch/choices/resume-launch-recipe'
import { translate } from '@/i18n/i18n'

export type ResumeSleepingAgentSessionsOptions = {
  suppressNavigation?: boolean
  // Mounted in-place wakes own these claim keys until spawn succeeds; generic resume must neither launch nor clear their records.
  skipClaimKeys?: ReadonlySet<string>
  /** Called with the tab id of each freshly launched resume tab, so
   *  navigation-suppressed callers can background-mount exactly those tabs. */
  onSessionLaunched?: (tabId: string) => void
}

function getResumeLaunchTarget(worktreeId: string): AgentResumeLaunchTarget {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(worktreeId)
  const repo = worktree ? state.repos.find((entry) => entry.id === worktree.repoId) : null
  // The resume tab is created without a shell override, so the global Windows shell wins.
  const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
  // Why: a folder or nested-SSH workspace on a server runs on its SSH target, not the server.
  const connectionId = repo?.connectionId ?? getConnectionIdFromState(state, worktreeId)
  return resolveAgentResumeLaunchTarget({
    projectRuntime: getLocalProjectExecutionRuntimeContext(state, worktreeId),
    connectionId,
    executionHostId,
    worktreePath: worktree?.path,
    terminalWindowsShell: state.settings?.terminalWindowsShell,
    remotePlatform: resolveSshHostReportedPlatform(
      state,
      executionHostId,
      runtimeEnvironmentIdUnlessTwin(state, worktreeId),
      connectionId
    ),
    runtimeHostPlatform: resolveRuntimeHostReportedPlatform(readRuntimeStatuses(), executionHostId),
    runtimeHostTerminalWindowsShell: resolveRuntimeHostTerminalWindowsShell(
      readRuntimeStatuses(),
      executionHostId
    )
  })
}

function cannotResumeSession(): false {
  toast.error(
    translate(
      'auto.lib.resume.sleeping.agent.session.f235f604fd',
      'This agent session cannot be resumed.'
    )
  )
  return false
}

function openResumeTab(args: {
  worktreeId: string
  agent: SleepingAgentSessionRecord['agent']
  startupPlan: AgentStartupPlan
  providerSession?: AgentProviderSessionMetadata
  agentArgsOverride?: string
  // Saved-record resumes carry the saved-origin admission so an open chat
  // continuing the conversation refuses the automatic restore (#30930).
  savedRecord?: SleepingAgentSessionRecord
  options?: ResumeSleepingAgentSessionsOptions
}): boolean {
  const state = useAppStore.getState()
  const saved = args.savedRecord
  const savedStatus = saved ? state.agentStatusByPaneKey.get(saved.paneKey) : undefined
  const tab = state.createTab(args.worktreeId, undefined, undefined, {
    launchAgent: args.agent,
    pendingStartup: {
      command: args.startupPlan.launchCommand,
      ...(args.startupPlan.env ? { env: args.startupPlan.env } : {}),
      launchConfig: args.startupPlan.launchConfig,
      ...(args.providerSession ? { resumeProviderSession: args.providerSession } : {}),
      ...(saved
        ? {
            resumeOrigin: 'saved' as const,
            resumeSource: {
              cancelled: false,
              record: saved,
              ...(savedStatus
                ? {
                    expectedStatus: {
                      paneKey: saved.paneKey,
                      receivedAt: savedStatus.updatedAt,
                      stateStartedAt: savedStatus.stateStartedAt
                    }
                  }
                : {})
            }
          }
        : {}),
      launchAgent: args.agent,
      ...(args.agentArgsOverride ? { agentArgsOverride: args.agentArgsOverride } : {}),
      ...(args.startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: args.startupPlan.startupCommandDelivery }
        : {}),
      showSessionRestoredBanner: true,
      telemetry: {
        agent_kind: tuiAgentToAgentKind(args.agent),
        launch_source: 'sidebar',
        request_kind: 'resume'
      }
    },
    ...(args.providerSession
      ? {
          automaticResumeClaim: {
            worktreeId: args.worktreeId,
            launchAgent: args.agent,
            providerSession: args.providerSession
          }
        }
      : {}),
    ...(args.options?.suppressNavigation ? { activate: false, recordInteraction: false } : {})
  })
  if (!args.options?.suppressNavigation) {
    state.setActiveTabType('terminal', args.worktreeId)
  }
  persistAgentLaunchTabOrder(args.worktreeId, tab.id)
  args.options?.onSessionLaunched?.(tab.id)
  return true
}

// Why: mobile-driven wake runs on the desktop host renderer, so it must create
// the resume tab without stealing the desktop's active worktree/tab/view.
export function launchSleepingAgentSession(
  record: SleepingAgentSessionRecord,
  options?: ResumeSleepingAgentSessionsOptions
): boolean {
  const state = useAppStore.getState()
  const launchConfig = record.launchConfig
  const resumeTarget = getResumeLaunchTarget(record.worktreeId)
  const startupPlan = buildAgentResumeStartupPlan({
    agent: record.agent,
    providerSession: record.providerSession,
    cmdOverrides: state.settings?.agentCmdOverrides ?? {},
    ...resolveResumeLaunchRecipe(
      launchConfig,
      record.agent,
      record.providerSession,
      // Why null: this client's proxy and CA paths are wrong on a paired server.
      clientRunsWorkspace(state, record.worktreeId) ? state.settings : null
    ),
    platform: resumeTarget.platform,
    agentHostPlatform: resumeTarget.agentHostPlatform,
    shell: resumeTarget.shell,
    launchCwd: state.getKnownWorktreeById(record.worktreeId)?.path
  })
  if (!startupPlan) {
    toast.error(
      translate(
        'auto.lib.resume.sleeping.agent.session.f235f604fd',
        'This agent session cannot be resumed.'
      )
    )
    return false
  }

  const expectedStatus = state.agentStatusByPaneKey.get(record.paneKey)
  const tab = state.createTab(record.worktreeId, undefined, undefined, {
    launchAgent: record.agent,
    pendingStartup: {
      command: startupPlan.launchCommand,
      ...(startupPlan.env ? { env: startupPlan.env } : {}),
      launchConfig: startupPlan.launchConfig,
      resumeProviderSession: record.providerSession,
      resumeOrigin: 'saved',
      resumeSource: {
        cancelled: false,
        record,
        ...(expectedStatus
          ? {
              expectedStatus: {
                paneKey: record.paneKey,
                receivedAt: expectedStatus.updatedAt,
                stateStartedAt: expectedStatus.stateStartedAt
              }
            }
          : {})
      },
      launchAgent: record.agent,
      ...(launchConfig ? { agentArgsOverride: startupPlan.launchConfig.agentArgs } : {}),
      ...(startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
        : {}),
      showSessionRestoredBanner: true,
      telemetry: {
        agent_kind: tuiAgentToAgentKind(record.agent),
        launch_source: 'sidebar',
        request_kind: 'resume'
      }
    },
    automaticResumeClaim: {
      worktreeId: record.worktreeId,
      launchAgent: record.agent,
      providerSession: record.providerSession,
      recordPaneKey: record.paneKey
    },
    ...(options?.suppressNavigation ? { activate: false, recordInteraction: false } : {})
  })
  state.clearSleepingAgentSession(record.paneKey)
  if (!options?.suppressNavigation) {
    state.setActiveTabType('terminal', record.worktreeId)
  }
  persistAgentLaunchTabOrder(record.worktreeId, tab.id)
  options?.onSessionLaunched?.(tab.id)
  return true
}
