import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  isFinalAutomationRunStatus,
  type ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import {
  WORKER_AUTO_CLOSE_GRACE_MS,
  type WorkerAutoCloseState
} from '../../shared/orchestration/workers/worker-auto-close'
import { closeAutomationChat } from './close-automation-chat'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { watchAutomationChatWork } from './watch-automation-chat-work'
import { chatIsIdle } from '../external-conversations/external-conversation-chat'
import { isBotSessionThreadLinked } from '../bots/bot-chat-replacement'

const CLOSE_RETRY_MS = 15_000

type AutomationChatAutoCloseStore = Pick<
  Store,
  'listAutomationRuns' | 'updateAutomationRunChatAutoClose' | 'flushPendingOrThrowAsync'
>

export class AutomationChatAutoClose {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly closing = new Set<string>()
  private readonly runsBySession = new Map<string, { runId: string; automationId: string }>()
  private stopWork: (() => void) | null = null
  private stopped = false
  private generation = 0

  constructor(
    private readonly store: AutomationChatAutoCloseStore,
    private readonly runtime: OrcaRuntimeService
  ) {}

  start(): void {
    this.stopped = false
    this.generation += 1
    this.runsBySession.clear()
    for (const run of this.store.listAutomationRuns()) {
      if (run.chatAutoClose) {
        this.runsBySession.set(run.chatAutoClose.sessionId, {
          runId: run.id,
          automationId: run.automationId
        })
      }
    }
    this.stopWork?.()
    this.stopWork = watchAutomationChatWork((sessionId) => this.observeWork(sessionId))
    void this.sweep()
  }

  stop(): void {
    this.stopped = true
    this.generation += 1
    this.stopWork?.()
    this.stopWork = null
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.closing.clear()
    this.runsBySession.clear()
  }

  async track(sessionId: string, runId: string): Promise<void> {
    const run = this.runById(runId)
    if (
      run?.sessionKind !== 'chat' ||
      (run.chatSessionId !== null && run.chatSessionId !== sessionId) ||
      (run.chatAutoClose && run.chatAutoClose.sessionId !== sessionId) ||
      isBotSessionThreadLinked(this.runtime, sessionId)
    ) {
      return
    }
    if (run.chatAutoClose) {
      this.runsBySession.set(sessionId, { runId, automationId: run.automationId })
      this.finish(runId)
      return
    }
    const updated = this.write(runId, sessionId, {
      sessionId,
      closesAt: null,
      kept: false
    })
    if (updated) {
      this.runsBySession.set(sessionId, { runId, automationId: updated.automationId })
      this.schedule(updated)
      await this.store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    }
  }

  read(sessionId: string): WorkerAutoCloseState | null {
    const lifecycle = this.runForSession(sessionId)?.chatAutoClose
    if (!lifecycle) {
      return null
    }
    return lifecycle.kept
      ? { kept: true, automation: true }
      : {
          kept: false,
          closesAt: lifecycle.closesAt === null ? null : new Date(lifecycle.closesAt).toISOString(),
          automation: true
        }
  }

  async setKeptOpen(sessionId: string, keep: boolean): Promise<WorkerAutoCloseState | null> {
    const run = this.runForSession(sessionId)
    const lifecycle = run?.chatAutoClose
    if (!run || !lifecycle) {
      return null
    }
    const closesAt = keep
      ? null
      : isFinalAutomationRunStatus(run.status) && chatIsIdle(getStructuredAgentSessionHost(), sessionId)
        ? Date.now() + WORKER_AUTO_CLOSE_GRACE_MS
        : null
    const updated = this.write(run.id, sessionId, { sessionId, closesAt, kept: keep })
    if (updated) {
      this.schedule(updated)
    }
    await this.store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    return this.read(sessionId)
  }

  async sweep(): Promise<void> {
    if (this.stopped) {
      return
    }
    const generation = this.generation
    try {
      for (const run of this.store.listAutomationRuns()) {
        const lifecycle = run.chatAutoClose
        if (!lifecycle || this.stopped || generation !== this.generation) {
          continue
        }
        if (isBotSessionThreadLinked(this.runtime, lifecycle.sessionId)) {
          this.clearTimer(lifecycle.sessionId)
          this.write(run.id, lifecycle.sessionId, null)
          continue
        }
        if (lifecycle.kept || !isFinalAutomationRunStatus(run.status)) {
          this.clearTimer(lifecycle.sessionId)
        } else if (lifecycle.closesAt === null) {
          this.clearTimer(lifecycle.sessionId)
          this.finish(run.id)
        } else if (lifecycle.closesAt <= Date.now()) {
          if (!this.closing.has(lifecycle.sessionId)) {
            await this.close(run.id, lifecycle.sessionId, lifecycle.closesAt)
          }
        } else {
          this.schedule(run)
        }
      }
    } catch (error) {
      console.warn('[automations] could not recover run chat countdowns:', error)
    }
  }

  private observeWork(sessionId: string): void {
    if (this.stopped || this.closing.has(sessionId)) {
      return
    }
    const run = this.runForSession(sessionId)
    const lifecycle = run?.chatAutoClose
    const work = getStructuredAgentSessionHost()?.publishedWork(sessionId)
    if (!run || !lifecycle || lifecycle.kept || !work) {
      return
    }
    if (work.working || work.actionablePrompts.length > 0) {
      if (lifecycle.closesAt !== null) {
        this.clearTimer(sessionId)
        this.write(run.id, sessionId, { sessionId, closesAt: null, kept: false })
      }
    } else if (isFinalAutomationRunStatus(run.status) && lifecycle.closesAt === null) {
      this.finish(run.id)
    }
  }

  private runById(runId: string): ReadonlyAutomationRun | null {
    return this.store.listAutomationRuns().find((run) => run.id === runId) ?? null
  }

  private runForSession(sessionId: string): ReadonlyAutomationRun | null {
    const tracked = this.runsBySession.get(sessionId)
    if (!tracked || isBotSessionThreadLinked(this.runtime, sessionId)) {
      return null
    }
    return (
      this.store
        .listAutomationRuns(tracked.automationId)
        .find((run) => run.id === tracked.runId && run.chatAutoClose?.sessionId === sessionId) ?? null
    )
  }

  private write(
    runId: string,
    sessionId: string,
    lifecycle: { sessionId: string; closesAt: number | null; kept: boolean } | null
  ): ReadonlyAutomationRun | null {
    const run = this.runById(runId)
    const updated = run
      ? this.store.updateAutomationRunChatAutoClose(run, sessionId, lifecycle)
      : null
    if (updated && lifecycle === null) {
      this.runsBySession.delete(sessionId)
    }
    return updated
  }

  finish(runId: string): void {
    const run = this.runById(runId)
    const lifecycle = run?.chatAutoClose
    if (
      this.stopped ||
      !run ||
      !lifecycle ||
      lifecycle.kept ||
      lifecycle.closesAt !== null ||
      !isFinalAutomationRunStatus(run.status) ||
      !chatIsIdle(getStructuredAgentSessionHost(), lifecycle.sessionId)
    ) {
      return
    }
    const updated = this.write(run.id, lifecycle.sessionId, {
      sessionId: lifecycle.sessionId,
      closesAt: Date.now() + WORKER_AUTO_CLOSE_GRACE_MS,
      kept: false
    })
    if (updated) {
      this.schedule(updated)
    }
  }

  private schedule(run: ReadonlyAutomationRun, minimumDelayMs = 0): void {
    const lifecycle = run.chatAutoClose
    if (!lifecycle) {
      return
    }
    this.clearTimer(lifecycle.sessionId)
    if (this.stopped || lifecycle.kept || lifecycle.closesAt === null) {
      return
    }
    const runId = run.id
    const sessionId = lifecycle.sessionId
    const closesAt = lifecycle.closesAt
    const timer = setTimeout(
      () => {
        this.timers.delete(sessionId)
        void this.close(runId, sessionId, closesAt)
      },
      Math.max(minimumDelayMs, closesAt - Date.now())
    )
    this.timers.set(sessionId, timer)
  }

  private clearTimer(sessionId: string): void {
    clearTimeout(this.timers.get(sessionId))
    this.timers.delete(sessionId)
  }

  private closeStillWanted(runId: string, sessionId: string, closesAt: number): boolean {
    const run = this.runById(runId)
    return (
      !this.stopped &&
      run !== null &&
      isFinalAutomationRunStatus(run.status) &&
      run.chatAutoClose?.sessionId === sessionId &&
      run.chatAutoClose.kept === false &&
      run.chatAutoClose.closesAt === closesAt
    )
  }

  private async close(runId: string, sessionId: string, closesAt: number): Promise<void> {
    if (this.closing.has(sessionId) || !this.closeStillWanted(runId, sessionId, closesAt)) {
      return
    }
    if (isBotSessionThreadLinked(this.runtime, sessionId)) {
      this.clearTimer(sessionId)
      this.write(runId, sessionId, null)
      return
    }
    const generation = this.generation
    const active = () => !this.stopped && generation === this.generation
    this.closing.add(sessionId)
    this.clearTimer(sessionId)
    try {
      const outcome = await closeAutomationChat({
        runtime: this.runtime,
        sessionId,
        closesAt,
        wanted: () => active() && this.closeStillWanted(runId, sessionId, closesAt)
      })
      if (!active()) {
        return
      }
      if (
        outcome === 'closed' ||
        (outcome === 'abandoned' && this.closeStillWanted(runId, sessionId, closesAt))
      ) {
        this.write(runId, sessionId, null)
      } else if (outcome === 'busy' && this.closeStillWanted(runId, sessionId, closesAt)) {
        this.write(runId, sessionId, { sessionId, closesAt: null, kept: false })
      }
    } catch (error) {
      console.warn('[automations] could not close a finished run chat:', error)
    } finally {
      if (active()) {
        this.closing.delete(sessionId)
        this.observeWork(sessionId)
        const current = this.runById(runId)
        if (current?.chatAutoClose?.sessionId === sessionId) {
          this.schedule(current, CLOSE_RETRY_MS)
        }
      }
    }
  }
}
