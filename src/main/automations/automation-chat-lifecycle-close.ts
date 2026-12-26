import {
  isFinalAutomationRunStatus,
  type AutomationRunChatAutoClose,
  type ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../shared/orchestration/workers/worker-auto-close'
import type { AutomationChatLifecycleDeps } from './automation-chat-lifecycle-deps'

const CLOSE_RETRY_MS = 15_000

function chatCloseStillWanted(
  deps: AutomationChatLifecycleDeps,
  runId: string,
  sessionId: string,
  snapshot: AutomationRunChatAutoClose
): boolean {
  const run = deps.store
    .listAutomationRuns()
    .find((entry) => entry.id === runId)
  return (
    run !== null &&
    run !== undefined &&
    isFinalAutomationRunStatus(run.status) &&
    run.chatAutoClose?.sessionId === sessionId &&
    run.chatAutoClose.kept === false &&
    run.chatAutoClose.closesAt === snapshot.closesAt &&
    run.chatAutoClose.activityGeneration === snapshot.activityGeneration &&
    (run.chatAutoClose.workspaceId === null || run.chatAutoClose.workspaceId === run.workspaceId)
  )
}

export function createChatCloseRunner(
  deps: AutomationChatLifecycleDeps,
  state: { stopped: boolean; generation: number },
  schedule: (run: ReadonlyAutomationRun, minimumDelayMs?: number) => void,
  clearTimer: (sessionId: string) => void
): (runId: string, sessionId: string, snapshot: AutomationRunChatAutoClose) => Promise<void> {
  const stillWanted = (
    runId: string,
    sessionId: string,
    snapshot: AutomationRunChatAutoClose
  ): boolean =>
    !state.stopped && chatCloseStillWanted(deps, runId, sessionId, snapshot)

  return async (runId, sessionId, snapshot) => {
    if (deps.closing.has(sessionId) || !stillWanted(runId, sessionId, snapshot)) {
      return
    }
    if (deps.host.isThreadLinked(sessionId)) {
      clearTimer(sessionId)
      deps.write(runId, sessionId, null)
      return
    }
    const generation = state.generation
    const active = () => !state.stopped && generation === state.generation
    deps.closing.add(sessionId)
    clearTimer(sessionId)
    if (!(await deps.persist(sessionId)) || !active() || !stillWanted(runId, sessionId, snapshot)) {
      if (active()) {
        deps.closing.delete(sessionId)
        const current = deps.store.listAutomationRuns().find((entry) => entry.id === runId)
        if (current) {
          schedule(current, CLOSE_RETRY_MS)
        }
      }
      return
    }
    const closesAt = snapshot.closesAt ?? deps.host.now()
    try {
      const outcome = await deps.host.closeChat({
        runtime: deps.runtime,
        sessionId,
        closesAt,
        graceStartedAt: snapshot.graceStartedAt ?? closesAt - WORKER_AUTO_CLOSE_GRACE_MS,
        wanted: () => active() && stillWanted(runId, sessionId, snapshot)
      })
      if (!active()) {
        return
      }
      if (
        outcome === 'closed' ||
        (outcome === 'abandoned' && stillWanted(runId, sessionId, snapshot))
      ) {
        deps.write(runId, sessionId, null)
      } else if (outcome === 'busy' && stillWanted(runId, sessionId, snapshot)) {
        const current = deps.store.listAutomationRuns().find((entry) => entry.id === runId)
        deps.write(runId, sessionId, {
          sessionId,
          workspaceId: current?.workspaceId ?? null,
          closesAt: null,
          kept: false,
          graceStartedAt: null,
          activityGeneration: snapshot.activityGeneration
        })
      }
    } catch (error) {
      console.warn('[automations] could not close a finished run chat:', error)
    } finally {
      if (active()) {
        deps.closing.delete(sessionId)
        deps.observeWork(sessionId)
        const current = deps.store.listAutomationRuns().find((entry) => entry.id === runId)
        if (current?.chatAutoClose?.sessionId === sessionId) {
          schedule(current, CLOSE_RETRY_MS)
        }
      }
    }
  }
}
