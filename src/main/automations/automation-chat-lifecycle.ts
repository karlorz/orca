import {
  isFinalAutomationRunStatus,
  type AutomationRunChatAutoClose,
  type ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import {
  WORKER_AUTO_CLOSE_GRACE_MS,
  type WorkerAutoCloseState
} from '../../shared/orchestration/workers/worker-auto-close'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type { AutomationChatLifecycleDeps } from './automation-chat-lifecycle-deps'
import {
  automationChatIsPositivelyIdleFromWork,
  type AutomationChatAutoCloseHost
} from './automation-chat-auto-close-host'
import { automationChatAutoCloseState } from './automation-chat-auto-close-state'
import { createChatCloseRunner } from './automation-chat-lifecycle-close'

export class AutomationChatLifecycle {
  private readonly closeSession: (
    runId: string,
    sessionId: string,
    snapshot: AutomationRunChatAutoClose
  ) => Promise<void>

  constructor(
    private readonly deps: AutomationChatLifecycleDeps,
    private readonly state: { stopped: boolean; generation: number },
    private readonly host: AutomationChatAutoCloseHost
  ) {
    this.closeSession = createChatCloseRunner(
      deps,
      state,
      (run, minimumDelayMs) => this.schedule(run, minimumDelayMs),
      (sessionId) => this.clearTimer(sessionId)
    )
  }

  resetSessionTracking(runs: readonly ReadonlyAutomationRun[]): void {
    this.deps.runsBySession.clear()
    for (const run of runs) {
      if (run.chatAutoClose) {
        this.deps.runsBySession.set(run.chatAutoClose.sessionId, {
          runId: run.id,
          automationId: run.automationId
        })
      }
    }
  }

  clearTracking(): void {
    this.deps.runsBySession.clear()
  }

  clearChatTimers(): void {
    for (const key of [...this.deps.timers.keys()]) {
      if (!key.startsWith('terminal:')) {
        this.clearTimer(key)
      }
    }
  }

  private runById(runId: string): ReadonlyAutomationRun | null {
    return this.deps.store.listAutomationRuns().find((entry) => entry.id === runId) ?? null
  }

  private runForSession(sessionId: string): ReadonlyAutomationRun | null {
    const tracked = this.deps.runsBySession.get(sessionId)
    if (!tracked || this.host.isThreadLinked(sessionId)) {
      return null
    }
    return (
      this.deps.store
        .listAutomationRuns(tracked.automationId)
        .find(
          (run) => run.id === tracked.runId && run.chatAutoClose?.sessionId === sessionId
        ) ?? null
    )
  }

  async track(sessionId: string, runId: string): Promise<void> {
    const run = this.runById(runId)
    if (
      run?.sessionKind !== 'chat' ||
      (run.chatSessionId !== null && run.chatSessionId !== sessionId) ||
      (run.chatAutoClose && run.chatAutoClose.sessionId !== sessionId) ||
      this.host.isThreadLinked(sessionId)
    ) {
      return
    }
    if (run.chatAutoClose) {
      this.deps.runsBySession.set(sessionId, { runId, automationId: run.automationId })
      this.finish(runId)
      return
    }
    const updated = this.deps.write(runId, sessionId, {
      sessionId,
      workspaceId: run.workspaceId,
      closesAt: null,
      kept: false,
      graceStartedAt: null,
      activityGeneration: 0
    })
    if (updated) {
      this.deps.runsBySession.set(sessionId, { runId, automationId: updated.automationId })
      this.schedule(updated)
      if (!(await this.deps.persist(sessionId))) {
        this.deps.persistFailed.add(sessionId)
      }
      this.finish(runId)
    }
  }

  read(sessionId: string): WorkerAutoCloseState | null {
    const lifecycle = this.runForSession(sessionId)?.chatAutoClose
    if (!lifecycle) {
      return null
    }
    if (lifecycle.kept && this.deps.persistFailed.has(sessionId)) {
      return { kept: true, automation: true, saved: false }
    }
    return automationChatAutoCloseState(lifecycle)
  }

  async setKeptOpen(
    sessionId: string,
    keep: boolean
  ): Promise<WorkerAutoCloseState | null> {
    const run = this.runForSession(sessionId)
    const lifecycle = run?.chatAutoClose
    if (!run || !lifecycle) {
      return null
    }
    const now = this.host.now()
    const idle = automationChatIsPositivelyIdleFromWork(this.host.publishedWork(sessionId))
    const closesAt = keep
      ? null
      : isFinalAutomationRunStatus(run.status) && idle
        ? now + WORKER_AUTO_CLOSE_GRACE_MS
        : null
    const updated = this.deps.write(run.id, sessionId, {
      sessionId,
      workspaceId: run.workspaceId,
      closesAt,
      kept: keep,
      graceStartedAt: keep ? lifecycle.graceStartedAt : idle ? now : null,
      activityGeneration: lifecycle.activityGeneration
    })
    if (updated) {
      this.schedule(updated)
    }
    if (!(await this.deps.persist(sessionId))) {
      this.deps.persistFailed.add(sessionId)
      throw new OrchestrationError(
        'runtime_unavailable',
        'Could not save Keep open. The chat stays open on this host until save succeeds.'
      )
    }
    this.deps.persistFailed.delete(sessionId)
    return this.deps.read(sessionId)
  }

  async sweepChat(runs: readonly ReadonlyAutomationRun[], generation: number): Promise<void> {
    for (const run of runs) {
      const lifecycle = run.chatAutoClose
      if (!lifecycle || this.state.stopped || generation !== this.state.generation) {
        continue
      }
      if (this.host.isThreadLinked(lifecycle.sessionId)) {
        this.clearTimer(lifecycle.sessionId)
        this.deps.write(run.id, lifecycle.sessionId, null)
      } else if (lifecycle.kept || !isFinalAutomationRunStatus(run.status)) {
        this.clearTimer(lifecycle.sessionId)
      } else if (lifecycle.closesAt === null) {
        this.clearTimer(lifecycle.sessionId)
        this.finish(run.id)
      } else if (lifecycle.closesAt <= this.host.now()) {
        if (!this.deps.closing.has(lifecycle.sessionId)) {
          await this.closeSession(run.id, lifecycle.sessionId, lifecycle)
        }
      } else {
        this.schedule(run)
      }
    }
  }

  observeWork(sessionId: string): void {
    if (this.state.stopped) {
      return
    }
    const run = this.runForSession(sessionId)
    const lifecycle = run?.chatAutoClose
    const work = this.host.publishedWork(sessionId)
    if (!run || !lifecycle || lifecycle.kept || !work) {
      return
    }
    if (work.working || work.actionablePrompts.length > 0) {
      this.clearTimer(sessionId)
      this.deps.write(run.id, sessionId, {
        sessionId,
        workspaceId: run.workspaceId,
        closesAt: null,
        kept: false,
        graceStartedAt: null,
        activityGeneration: lifecycle.activityGeneration + 1
      })
      void this.deps.persist(sessionId).then((ok) => {
        if (!ok) {
          this.deps.persistFailed.add(sessionId)
        }
      })
      return
    }
    if (isFinalAutomationRunStatus(run.status) && lifecycle.closesAt === null) {
      this.finish(run.id)
    }
  }

  finish(runId: string): void {
    const run = this.runById(runId)
    const lifecycle = run?.chatAutoClose
    if (
      this.state.stopped ||
      !run ||
      !lifecycle ||
      lifecycle.kept ||
      lifecycle.closesAt !== null ||
      !isFinalAutomationRunStatus(run.status) ||
      !automationChatIsPositivelyIdleFromWork(this.host.publishedWork(lifecycle.sessionId))
    ) {
      return
    }
    const now = this.host.now()
    const updated = this.deps.write(run.id, lifecycle.sessionId, {
      sessionId: lifecycle.sessionId,
      workspaceId: run.workspaceId,
      closesAt: now + WORKER_AUTO_CLOSE_GRACE_MS,
      kept: false,
      graceStartedAt: now,
      activityGeneration: lifecycle.activityGeneration
    })
    if (updated) {
      this.schedule(updated)
      void this.deps.persist(lifecycle.sessionId).then((ok) => {
        if (!ok) {
          this.deps.persistFailed.add(lifecycle.sessionId)
        }
      })
    }
  }

  schedule(run: ReadonlyAutomationRun, minimumDelayMs = 0): void {
    const lifecycle = run.chatAutoClose
    if (!lifecycle) {
      return
    }
    this.clearTimer(lifecycle.sessionId)
    if (this.state.stopped || lifecycle.kept || lifecycle.closesAt === null) {
      return
    }
    const runId = run.id
    const sessionId = lifecycle.sessionId
    const snapshot = lifecycle
    const timer = setTimeout(
      () => {
        this.deps.timers.delete(sessionId)
        void this.closeSession(runId, sessionId, snapshot)
      },
      Math.max(minimumDelayMs, lifecycle.closesAt - this.host.now())
    )
    this.deps.timers.set(sessionId, timer)
  }

  clearTimer(sessionId: string): void {
    clearTimeout(this.deps.timers.get(sessionId))
    this.deps.timers.delete(sessionId)
  }
}
