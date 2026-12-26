import { toast } from 'sonner'
import { agentActionSender } from '@/lib/workspace/ownership/owner-agent-action'
import {
  activateAndRevealWorktreeWithOutcome,
  activateAndRevealFolderWorkspaceWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import {
  openRunChat,
  openRunTerminalOnOwner,
  workspaceUnavailableMessage
} from './automation-run-chat-open'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { buildAutomationRunOpenLayout } from './automation-run-pane-layout'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import type { AutomationsPageActionContext } from '../automations-page-action-context'
import { launchSleepingAgentSession } from '@/lib/agent-session/resume/sleeping-agent-session-launch'
import { agentResumeOriginNamesAnotherExecutionHost } from '@/lib/agent-session/resume/sleeping-record-execution-host-scope'
import {
  findAutomationRunResumeTarget,
  findAutomationRunSleepingRecord
} from './automation-run-resume-target'

let cancelPendingReveal: (() => void) | undefined

/** Opens the recorded run session when its host-qualified workspace is alive. */
export function createAutomationRunWorkspaceAction({
  list
}: {
  list: Pick<AutomationsPageActionContext['list'], 'runTargetFor'>
}) {
  function revealRunWorkspace(run: AutomationRun, ownerOpened = false): void {
    const appStore = useAppStore.getState()
    const {
      worktree: runWorktree,
      ownerEnvironmentId,
      expectedPairingRevision,
      terminalTarget,
      viewState: runViewState
    } = list.runTargetFor(run)
    const currentLayout = terminalTarget
      ? appStore.terminalLayoutsByTabId[terminalTarget.tabId]
      : null
    if (!run.workspaceId || !runViewState.canOpen) {
      toast.error(runViewState.statusLabel)
      return
    }
    const paneRef = parsePaneKey(run.terminalPaneKey ?? '')
    if (!runWorktree) {
      if (ownerEnvironmentId && paneRef) {
        const workspaceId = run.workspaceId
        const navigation = () => {
          const state = useAppStore.getState()
          return [
            state.activeWorktreeId,
            state.activeWorkspaceExecutionHostId,
            state.activeModal,
            state.activeWorktreeId
              ? resolveWebSessionVisibleTabId(state, state.activeWorktreeId)
              : null
          ]
        }
        const origin = navigation()
        let cancelled = false
        const cancel = () => {
          cancelled = true
        }
        cancelPendingReveal = cancel
        const current = () =>
          !cancelled &&
          navigation().every((value, index) => value === origin[index]) &&
          list.runTargetFor(run).viewState.canOpen
        const unsubscribe = useAppStore.subscribe(() => {
          if (!current()) {
            cancel()
          }
        })
        void (async () => {
          try {
            if (
              !(await openRunTerminalOnOwner(
                workspaceId,
                ownerEnvironmentId,
                paneRef,
                expectedPairingRevision
              )) ||
              !current()
            ) {
              return
            }
            await appStore.fetchRuntimeEnvironmentRepos(ownerEnvironmentId)
            if (!current()) {
              return
            }
            await appStore.fetchAllWorktrees({
              visibilityOwnerHostId: `runtime:${encodeURIComponent(ownerEnvironmentId)}`
            })
            if (!current()) {
              return
            }
            if (list.runTargetFor(run).worktree) {
              revealRunWorkspace(run, true)
            } else {
              toast.error(workspaceUnavailableMessage())
            }
          } catch {
            if (current()) {
              toast.error(workspaceUnavailableMessage())
            }
          } finally {
            unsubscribe()
            if (cancelPendingReveal === cancel) {
              cancelPendingReveal = undefined
            }
          }
        })()
      }
      return
    }
    const reveal = (workspaceId = run.workspaceId!) => {
      const options = {
        executionHostId: runWorktree.hostId,
        runtimeEnvironmentId: ownerEnvironmentId,
        providesInitialSurface:
          runViewState.availability === 'terminal' || runViewState.availability === 'chat'
      }
      const scope = parseWorkspaceKey(workspaceId)
      const outcome =
        scope?.type === 'folder' && runViewState.availability !== 'terminal'
          ? activateAndRevealFolderWorkspaceWithOutcome(scope.folderWorkspaceId, options)
          : activateAndRevealWorktreeWithOutcome(workspaceId, options)
      return runViewState.availability === 'workspace'
        ? workspaceNavigationRequested(outcome)
        : 'opened' in outcome
    }
    if (runViewState.availability === 'chat' && run.chatSessionId) {
      const sessionId = run.chatSessionId
      const send =
        !isBotGroupMemberSession(sessionId) &&
        agentActionSender(run.workspaceId, runWorktree.hostId, sessionId)
      if (send) {
        void send({ action: 'view-run', sessionId, environmentId: ownerEnvironmentId })
        return
      }
      void openRunChat(run.workspaceId, run.chatSessionId, ownerEnvironmentId, reveal)
      return
    }
    if (runViewState.availability === 'history') {
      const record = findAutomationRunSleepingRecord(run, appStore)
      const historyHost = run.terminalHistory?.executionHostId
      if (
        record &&
        historyHost === 'local' &&
        runWorktree.hostId === 'local' &&
        !ownerEnvironmentId &&
        !agentResumeOriginNamesAnotherExecutionHost(
          run.terminalHistory?.connectionId ?? record.connectionId,
          historyHost
        )
      ) {
        const existing = findAutomationRunResumeTarget(record, appStore)
        if (existing) {
          const layout = appStore.terminalLayoutsByTabId[existing.tabId]
          if (existing.leafId && layout) {
            appStore.setTabLayout(existing.tabId, { ...layout, activeLeafId: existing.leafId })
          }
          appStore.setActiveTab(existing.tabId)
          appStore.setActiveTabType('terminal', run.workspaceId)
          return
        }
        if (
          launchSleepingAgentSession(record, {
            keepRecord: true,
            onSessionLaunched: (tabId) =>
              appStore.setTabCustomTitle(tabId, run.title, { recordInteraction: false })
          })
        ) {
          return
        }
      }
      toast.message(runViewState.statusLabel)
      return
    }
    if (runViewState.availability === 'terminal' && !terminalTarget) {
      if (!ownerEnvironmentId || !paneRef) {
        toast.error(runViewState.statusLabel)
        return
      }
      if (!reveal()) {
        toast.error(workspaceUnavailableMessage())
        return
      }
      // Why: the mirror may not hold the pane yet; the server focuses it when it arrives.
      if (!ownerOpened) {
        void openRunTerminalOnOwner(
          run.workspaceId,
          ownerEnvironmentId,
          paneRef,
          expectedPairingRevision
        )
      }
      return
    }
    if (terminalTarget && currentLayout) {
      appStore.setTabLayout(
        terminalTarget.tabId,
        buildAutomationRunOpenLayout({ target: terminalTarget, currentLayout })
      )
      if (reveal()) {
        appStore.setActiveTab(terminalTarget.tabId)
        appStore.setActiveTabType('terminal', run.workspaceId)
        if (!ownerOpened) {
          activateTerminalTabOnOwner(
            run.workspaceId,
            terminalTarget.tabId,
            terminalTarget.leafId,
            ownerEnvironmentId,
            expectedPairingRevision
          )
        }
        return
      }
    }
    if (!reveal()) {
      toast.error(workspaceUnavailableMessage())
      return
    }
    // A missing paired mirror is unverifiable; only a qualified local run may launch here.
    if (runWorktree.hostId === 'local' && !ownerEnvironmentId && paneRef && !run.terminalPtyId) {
      const record = findAutomationRunSleepingRecord(run, appStore)
      const historyHost = run.terminalHistory?.executionHostId
      if (
        record?.worktreeId === run.workspaceId &&
        historyHost === 'local' &&
        !agentResumeOriginNamesAnotherExecutionHost(
          run.terminalHistory?.connectionId ?? record.connectionId,
          historyHost
        )
      ) {
        const existing = findAutomationRunResumeTarget(record, appStore)
        if (existing) {
          const layout = appStore.terminalLayoutsByTabId[existing.tabId]
          if (existing.leafId && layout) {
            appStore.setTabLayout(existing.tabId, { ...layout, activeLeafId: existing.leafId })
          }
          appStore.setActiveTab(existing.tabId)
          appStore.setActiveTabType('terminal', run.workspaceId)
          return
        }
        if (
          launchSleepingAgentSession(record, {
            onSessionLaunched: (tabId) =>
              appStore.setTabCustomTitle(tabId, run.title, { recordInteraction: false })
          })
        ) {
          return
        }
      }
    }
    toast.message(runViewState.statusLabel)
  }
  return (run: AutomationRun): void => {
    cancelPendingReveal?.()
    revealRunWorkspace(run)
  }
}

export type AutomationRunWorkspaceAction = ReturnType<typeof createAutomationRunWorkspaceAction>
export { openRunChat } from './automation-run-chat-open'
