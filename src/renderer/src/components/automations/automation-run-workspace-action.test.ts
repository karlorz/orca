import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AutomationRun } from '../../../../shared/automations-types'
import { singlePaneLayoutSnapshot } from '@/store/terminals/layout/terminal-single-pane-layout'
import { createAutomationRunWorkspaceAction } from './runs/automation-run-workspace-action'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveAutomationRunOpenTarget } from './runs/automation-run-open-target'
import { getAutomationRunViewState } from './runs/automation-run-view-state'
import type { AppState } from '@/store/types'

type LaunchOptions = { onSessionLaunched?: (tabId: string) => void }

const launchSleepingAgentSession = vi.hoisted(() =>
  vi.fn((_record: SleepingAgentSessionRecord, _options?: LaunchOptions) => true)
)

vi.mock('@/lib/agent-session/resume/sleeping-agent-session-launch', () => ({
  launchSleepingAgentSession
}))

const leafId = '11111111-1111-4111-8111-111111111111'
const paneKey = `tab-1:${leafId}`
const worktreeId = 'wt-downloads'

const mocks = vi.hoisted(() => {
  const pendingStartupByTabId: AppState['pendingStartupByTabId'] = {}
  return {
    activateAndRevealWorktree: vi.fn((..._args: unknown[]) => true),
    toastMessage: vi.fn(),
    toastError: vi.fn(),
    setActiveTab: vi.fn(),
    setActiveTabType: vi.fn(),
    setTabLayout: vi.fn(),
    setTabCustomTitle: vi.fn(),
    createTab: vi.fn(() => ({ id: 'tab-1' })),
    setState: vi.fn(),
    captureSleepingAgentSessionsByWorktree: vi.fn(),
    agentStatusByPaneKey: new Map(),
    pendingStartupByTabId,
    automaticAgentResumeClaimsByTabId: {},
    terminalLayoutsByTabId: {} as Record<string, ReturnType<typeof singlePaneLayoutSnapshot>>,
    ptyIdsByTabId: {} as Record<string, string[]>,
    tabsByWorktree: {} as Record<string, { id: string; worktreeId: string }[]>,
    sleepingAgentSessionsByPaneKey: {} as Record<string, SleepingAgentSessionRecord>
  }
})

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorktree: mocks.activateAndRevealWorktree,
  activateAndRevealWorktreeWithOutcome: (...args: unknown[]) => {
    const opened = mocks.activateAndRevealWorktree(...args)
    return opened
      ? { opened: { primaryTabId: null } }
      : { refused: { reason: 'workspace-missing', failureNotified: false } }
  },
  activateAndRevealFolderWorkspaceWithOutcome: (...args: unknown[]) => {
    const opened = mocks.activateAndRevealWorktree(...args)
    return opened
      ? { opened: { primaryTabId: null } }
      : { refused: { reason: 'workspace-missing', failureNotified: false } }
  }
}))

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
    message: (...args: unknown[]) => mocks.toastMessage(...args)
  }
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      setActiveTab: mocks.setActiveTab,
      setActiveTabType: mocks.setActiveTabType,
      setTabLayout: mocks.setTabLayout,
      setTabCustomTitle: mocks.setTabCustomTitle,
      createTab: mocks.createTab,
      captureSleepingAgentSessionsByWorktree: mocks.captureSleepingAgentSessionsByWorktree,
      agentStatusByPaneKey: mocks.agentStatusByPaneKey,
      pendingStartupByTabId: mocks.pendingStartupByTabId,
      automaticAgentResumeClaimsByTabId: mocks.automaticAgentResumeClaimsByTabId,
      terminalLayoutsByTabId: mocks.terminalLayoutsByTabId,
      ptyIdsByTabId: mocks.ptyIdsByTabId,
      tabsByWorktree: mocks.tabsByWorktree,
      getTab: (tabId: string) => {
        for (const tabs of Object.values(mocks.tabsByWorktree)) {
          const tab = tabs.find((candidate) => candidate.id === tabId)
          if (tab) {
            return tab
          }
        }
        return null
      },
      sleepingAgentSessionsByPaneKey: mocks.sleepingAgentSessionsByPaneKey
    }),
    setState: (...args: unknown[]) => mocks.setState(...args)
  }
}))

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-2',
    automationId: 'automation-1',
    title: 'ping',
    scheduledFor: 1,
    status: 'completed',
    trigger: 'manual',
    workspaceId: worktreeId,
    workspaceDisplayName: 'Downloads',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab-1',
    terminalPaneKey: paneKey,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1,
    dispatchedAt: 1,
    createdAt: 1,
    ...overrides
  }
}

function makeSleepingRecord(): SleepingAgentSessionRecord {
  return {
    paneKey,
    tabId: 'tab-1',
    worktreeId,
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    prompt: 'ping',
    state: 'done',
    origin: 'worktree-sleep',
    capturedAt: 1,
    updatedAt: 1
  }
}

function openRun(run: AutomationRun = makeRun()): void {
  const action = createAutomationRunWorkspaceAction({
    list: {
      runTargetFor: (targetRun) => {
        const terminalTarget = resolveAutomationRunOpenTarget({
          run: targetRun,
          terminalTabExists: !!mocks.tabsByWorktree[worktreeId]?.some((tab) => tab.id === 'tab-1'),
          currentLayout: mocks.terminalLayoutsByTabId['tab-1'],
          livePtyIds: mocks.ptyIdsByTabId['tab-1'] ?? []
        })
        return {
          worktree: makeWorktree({ id: worktreeId, repoId: 'repo-1', hostId: 'local' }),
          catalogAuthority: null,
          workspaceCatalogHostId: 'local',
          ownerEnvironmentId: null,
          expectedPairingRevision: undefined,
          terminalTarget,
          viewState: getAutomationRunViewState({
            run: targetRun,
            workspaceExists: true,
            terminalTargetExists: !!terminalTarget
          })
        }
      }
    }
  })
  action(run)
}

describe('automation run workspace action', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.activateAndRevealWorktree.mockReturnValue(true)
    mocks.createTab.mockReturnValue({ id: 'tab-1' })
    mocks.terminalLayoutsByTabId = {
      'tab-1': singlePaneLayoutSnapshot(leafId)
    }
    mocks.ptyIdsByTabId = { 'tab-1': [] }
    mocks.tabsByWorktree = {
      [worktreeId]: [{ id: 'tab-1', worktreeId }]
    }
    mocks.sleepingAgentSessionsByPaneKey = {
      [paneKey]: makeSleepingRecord()
    }
    mocks.agentStatusByPaneKey = new Map()
    mocks.pendingStartupByTabId = {}
    mocks.automaticAgentResumeClaimsByTabId = {}
    launchSleepingAgentSession.mockImplementation((_, options) => {
      options?.onSessionLaunched?.('tab-2')
      return true
    })
  })

  it('focuses a still-mounted pane after hibernation instead of launching --resume', () => {
    mocks.ptyIdsByTabId = {
      'tab-1': ['pty-reborn']
    }
    mocks.terminalLayoutsByTabId = {
      'tab-1': {
        ...singlePaneLayoutSnapshot(leafId),
        ptyIdsByLeafId: { [leafId]: 'pty-reborn' }
      }
    }

    openRun()

    expect(mocks.setActiveTab).toHaveBeenCalledWith('tab-1')
    expect(mocks.setActiveTabType).toHaveBeenCalledWith('terminal', 'wt-downloads')
    expect(mocks.createTab).not.toHaveBeenCalled()
    expect(mocks.setState).not.toHaveBeenCalled()
    expect(mocks.toastMessage).not.toHaveBeenCalled()
  })

  it('resumes through a fresh tab when the Claude tab was closed', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    const sleepingRecord = makeSleepingRecord()
    mocks.sleepingAgentSessionsByPaneKey = { [paneKey]: sleepingRecord }

    openRun()

    expect(mocks.activateAndRevealWorktree).toHaveBeenCalledWith(
      worktreeId,
      expect.objectContaining({ executionHostId: 'local' })
    )
    expect(launchSleepingAgentSession).toHaveBeenCalledWith(
      sleepingRecord,
      expect.objectContaining({ onSessionLaunched: expect.any(Function) })
    )
    expect(mocks.createTab).not.toHaveBeenCalled()
    expect(mocks.setTabLayout).not.toHaveBeenCalled()
    expect(mocks.setTabCustomTitle).toHaveBeenCalledWith('tab-2', 'ping', {
      recordInteraction: false
    })
    expect(mocks.toastMessage).not.toHaveBeenCalled()
  })

  it('does not steal another Claude session when the run pane key was cleared', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    mocks.sleepingAgentSessionsByPaneKey = { [paneKey]: makeSleepingRecord() }

    openRun(makeRun({ terminalPaneKey: null, terminalSessionId: null }))

    expect(mocks.createTab).not.toHaveBeenCalled()
    expect(mocks.toastMessage).toHaveBeenCalled()
  })

  it('does not remount a closed run while PTY identity still names the terminal', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    mocks.sleepingAgentSessionsByPaneKey = {}

    openRun(makeRun({ terminalPtyId: 'pty-1', providerSessionId: 'sess-closed' }))

    expect(launchSleepingAgentSession).not.toHaveBeenCalled()
    expect(mocks.createTab).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(mocks.toastMessage).not.toHaveBeenCalled()
  })

  it('does not synthesize a sleeping Antigravity session while PTY identity remains', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    mocks.sleepingAgentSessionsByPaneKey = {}
    openRun(makeRun({ terminalPtyId: 'pty-1', providerSessionId: 'agy-conv' }))

    expect(launchSleepingAgentSession).not.toHaveBeenCalled()
    expect(mocks.setState).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('does not synthesize a Pi resume without a transcript path', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    mocks.sleepingAgentSessionsByPaneKey = {}
    openRun(makeRun({ providerSessionId: 'pi-session' }))

    expect(mocks.createTab).not.toHaveBeenCalled()
    expect(mocks.toastMessage).toHaveBeenCalled()
  })

  it('focuses the queued resume on a second click instead of launching twice', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    const sleepingRecord = makeSleepingRecord()
    sleepingRecord.state = 'done'
    sleepingRecord.origin = 'live'
    sleepingRecord.restoreOnTabOpenOnly = true
    mocks.sleepingAgentSessionsByPaneKey = { [paneKey]: sleepingRecord }

    openRun()
    mocks.createTab.mockClear()
    mocks.tabsByWorktree = { [worktreeId]: [{ id: 'tab-2', worktreeId }] }
    mocks.automaticAgentResumeClaimsByTabId = {
      'tab-2': {
        worktreeId,
        launchAgent: 'claude',
        providerSession: sleepingRecord.providerSession
      }
    }
    mocks.sleepingAgentSessionsByPaneKey = {}
    mocks.pendingStartupByTabId = {
      'tab-2': {
        launchAgent: 'claude',
        resumeProviderSession: sleepingRecord.providerSession,
        resumeSource: { cancelled: false, record: sleepingRecord }
      }
    }
    openRun()

    expect(launchSleepingAgentSession).toHaveBeenCalledTimes(1)
    expect(mocks.setActiveTab).toHaveBeenLastCalledWith('tab-2')
    expect(mocks.toastMessage).not.toHaveBeenCalled()
  })

  it('falls back to workspace-only when this run has no sleeping session', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    mocks.sleepingAgentSessionsByPaneKey = {}

    openRun()

    expect(mocks.activateAndRevealWorktree).toHaveBeenCalledWith(
      worktreeId,
      expect.objectContaining({ executionHostId: 'local' })
    )
    expect(mocks.createTab).not.toHaveBeenCalled()
    expect(mocks.setActiveTab).not.toHaveBeenCalled()
    expect(mocks.toastMessage).toHaveBeenCalled()
  })

  it('does not resume a newer conversation that reused the recorded pane', () => {
    mocks.tabsByWorktree = { [worktreeId]: [] }
    openRun(makeRun({ providerSessionId: 'older-session' }))
    expect(launchSleepingAgentSession).not.toHaveBeenCalled()
    expect(mocks.toastMessage).toHaveBeenCalled()
  })
})
