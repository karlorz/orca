import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  AutomationRunChatAutoClose,
  AutomationRunTerminalAutoClose,
  ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import type { WorkerAutoCloseState } from '../../shared/orchestration/workers/worker-auto-close'
import { automationChatAutoCloseState } from './automation-chat-auto-close-state'
import { watchAutomationChatWork } from './watch-automation-chat-work'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { keepRefusedByAutomationRunTerminalClosing } from './terminal-retirement/automation-run-terminal-closing'
import {
  finishTerminalAutoClose,
  scheduleTerminalAutoClose,
  terminalAutoCloseEligible,
  terminalTimerKey,
  sweepTerminalAutoClose,
  type TerminalAutoCloseContext
} from './automation-run-terminal-auto-close'
import {
  defaultAutomationChatAutoCloseHost,
  type AutomationChatAutoCloseHost,
  type AutomationChatAutoCloseStore
} from './automation-chat-auto-close-host'
import { AutomationChatLifecycle } from './automation-chat-lifecycle'

export type { AutomationChatAutoCloseHost, AutomationChatAutoCloseStore }

const PERSIST_ATTEMPTS = 3

export class AutomationChatAutoClose {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly closing = new Set<string>()
  private readonly persistFailed = new Set<string>()
  private readonly runsBySession = new Map<string, { runId: string; automationId: string }>()
  private readonly lifecycleState = { stopped: false, generation: 0 }
  private persistChain: Promise<boolean> = Promise.resolve(true)
  private stopWork: (() => void) | null = null
  private readonly host: AutomationChatAutoCloseHost
  private readonly chat: AutomationChatLifecycle

  constructor(
    private readonly store: AutomationChatAutoCloseStore,
    private readonly runtime: OrcaRuntimeService,
    host?: Partial<AutomationChatAutoCloseHost>
  ) {
    this.host = { ...defaultAutomationChatAutoCloseHost(runtime, store), ...host }
    this.chat = new AutomationChatLifecycle(
      {
        store: this.store,
        runtime: this.runtime,
        host: this.host,
        timers: this.timers,
        closing: this.closing,
        persistFailed: this.persistFailed,
        runsBySession: this.runsBySession,
        persist: (key) => this.enqueuePersist(key),
        write: (runId, sessionId, lifecycle) => this.write(runId, sessionId, lifecycle),
        read: (sessionId) => this.chat.read(sessionId),
        observeWork: (sessionId) => this.chat.observeWork(sessionId)
      },
      this.lifecycleState,
      this.host
    )
  }

  start(): void {
    this.lifecycleState.stopped = false
    this.lifecycleState.generation += 1
    this.chat.resetSessionTracking(this.store.listAutomationRuns())
    this.stopWork?.()
    this.stopWork = (this.host.watchWork ?? watchAutomationChatWork)((sessionId) =>
      this.chat.observeWork(sessionId)
    )
    void this.sweep()
  }

  stop(): void {
    this.lifecycleState.stopped = true
    this.lifecycleState.generation += 1
    this.stopWork?.()
    this.stopWork = null
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.closing.clear()
    this.chat.clearTracking()
  }

  async track(sessionId: string, runId: string): Promise<void> {
    return this.chat.track(sessionId, runId)
  }

  async trackTerminal(
    runId: string,
    receipt: { paneKey: string; ptyId: string; incarnationId: string | null }
  ): Promise<void> {
    const run = this.runById(runId)
    if (!run || run.sessionKind !== 'terminal' || run.terminalAutoClose) {
      if (run?.terminalAutoClose) {
        this.finish(runId)
      }
      return
    }
    if (run.terminalPaneKey && run.terminalPaneKey !== receipt.paneKey) {
      return
    }
    const updated = this.writeTerminal(runId, {
      paneKey: receipt.paneKey,
      ptyId: receipt.ptyId,
      incarnationId: receipt.incarnationId,
      workspaceId: run.workspaceId,
      closesAt: null,
      kept: false,
      activityGeneration: 0,
      ...(terminalAutoCloseEligible(this.host, {
        ...receipt,
        workspaceId: run.workspaceId
      })
        ? { firstEnableGraceVersion: 1 as const }
        : {})
    })
    if (updated) {
      scheduleTerminalAutoClose(this.terminalCtx(), updated)
      if (await this.persistTerminal(receipt.paneKey)) {
        this.finish(runId)
      }
    }
  }

  observeWork(sessionId: string): void {
    this.chat.observeWork(sessionId)
  }

  read(sessionId: string): WorkerAutoCloseState | null {
    return this.chat.read(sessionId)
  }

  readTerminal(paneKey: string): WorkerAutoCloseState | null {
    const lifecycle = this.store
      .listAutomationRuns()
      .find((run) => run.terminalAutoClose?.paneKey === paneKey)?.terminalAutoClose
    // Advertise only admitted local lifecycles with an incarnation.
    if (
      !lifecycle ||
      !lifecycle.incarnationId ||
      (!lifecycle.kept &&
        (!terminalAutoCloseEligible(this.host, lifecycle) ||
          lifecycle.firstEnableGraceVersion !== 1))
    ) {
      return null
    }
    const state = automationChatAutoCloseState({
      sessionId: paneKey,
      workspaceId: lifecycle.workspaceId,
      closesAt: lifecycle.closesAt,
      kept: lifecycle.kept,
      graceStartedAt: null,
      activityGeneration: lifecycle.activityGeneration
    })
    if (lifecycle.kept && this.persistFailed.has(terminalTimerKey(paneKey))) {
      return { kept: true, automation: true, saved: false }
    }
    return state
  }

  async setTerminalKeptOpen(runId: string, keep: boolean): Promise<boolean> {
    const run = this.runById(runId)
    const lifecycle = run?.terminalAutoClose
    if (!run || !lifecycle || !lifecycle.incarnationId) {
      return false
    }
    if (keepRefusedByAutomationRunTerminalClosing(lifecycle.ptyId, lifecycle.incarnationId)) {
      throw new OrchestrationError(
        'runtime_unavailable',
        'Keep open is unavailable while the terminal is closing.'
      )
    }
    const updated = this.writeTerminal(runId, {
      ...lifecycle,
      kept: keep,
      closesAt: keep ? null : lifecycle.closesAt
    })
    if (updated) {
      scheduleTerminalAutoClose(this.terminalCtx(), updated)
    }
    if (!(await this.persistTerminal(lifecycle.paneKey))) {
      throw new OrchestrationError(
        'runtime_unavailable',
        'Could not save Keep open. The terminal stays open on this host until save succeeds.'
      )
    }
    return updated?.terminalAutoClose?.kept === keep
  }

  async setTerminalKeptOpenByPane(
    paneKey: string,
    keep: boolean
  ): Promise<WorkerAutoCloseState | null> {
    const run = this.store
      .listAutomationRuns()
      .find((entry) => entry.terminalAutoClose?.paneKey === paneKey)
    if (!run) {
      return null
    }
    const updated = await this.setTerminalKeptOpen(run.id, keep)
    return updated ? this.readTerminal(paneKey) : null
  }

  async setKeptOpen(sessionId: string, keep: boolean): Promise<WorkerAutoCloseState | null> {
    return this.chat.setKeptOpen(sessionId, keep)
  }

  async sweep(): Promise<void> {
    if (this.lifecycleState.stopped) {
      return
    }
    const generation = this.lifecycleState.generation
    try {
      await this.chat.sweepChat(this.store.listAutomationRuns(), generation)
      if (this.host.enableTerminalAutoClose) {
        await sweepTerminalAutoClose(this.terminalCtx(), this.store.listAutomationRuns(), (runId) =>
          this.finish(runId)
        )
      }
    } catch (error) {
      console.warn('[automations] could not recover run chat countdowns:', error)
    }
  }

  private runById(runId: string): ReadonlyAutomationRun | null {
    return this.store.listAutomationRuns().find((entry) => entry.id === runId) ?? null
  }

  private write(
    runId: string,
    sessionId: string,
    lifecycle: AutomationRunChatAutoClose | null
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

  private writeTerminal(
    runId: string,
    lifecycle: AutomationRunTerminalAutoClose | null
  ): ReadonlyAutomationRun | null {
    const run = this.runById(runId)
    return run ? this.store.updateAutomationRunTerminalAutoClose(run, lifecycle) : null
  }

  finish(runId: string): void {
    this.chat.finish(runId)
    if (this.host.enableTerminalAutoClose) {
      finishTerminalAutoClose(this.terminalCtx(), runId)
    }
  }

  private terminalCtx(): TerminalAutoCloseContext {
    const state = this.lifecycleState
    return {
      host: this.host,
      get stopped() {
        return state.stopped
      },
      get generation() {
        return state.generation
      },
      closing: this.closing,
      persistFailed: this.persistFailed,
      timers: this.timers,
      runById: (runId) => this.runById(runId),
      writeTerminal: (runId, lifecycle) => this.writeTerminal(runId, lifecycle),
      persistTerminal: (paneKey) => this.persistTerminal(paneKey),
      clearTimer: (key) => {
        clearTimeout(this.timers.get(key))
        this.timers.delete(key)
      }
    }
  }

  private async persistTerminal(paneKey: string): Promise<boolean> {
    const key = terminalTimerKey(paneKey)
    this.persistFailed.add(key)
    const saved = await this.enqueuePersist(key)
    if (saved) {
      this.persistFailed.delete(key)
    }
    return saved
  }

  private enqueuePersist(sessionId: string): Promise<boolean> {
    this.persistChain = this.persistChain.then(
      () => this.flushLifecycle(sessionId),
      () => this.flushLifecycle(sessionId)
    )
    return this.persistChain
  }

  private async flushLifecycle(sessionId?: string): Promise<boolean> {
    for (let attempt = 0; attempt < PERSIST_ATTEMPTS; attempt += 1) {
      try {
        await this.host.persist()
        if (sessionId) {
          this.persistFailed.delete(sessionId)
        }
        return true
      } catch (error) {
        console.warn('[automations] could not persist run chat auto-close:', error)
      }
    }
    if (sessionId) {
      this.persistFailed.add(sessionId)
    }
    return false
  }
}
