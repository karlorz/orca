import {
  isFinalAutomationRunStatus,
  type AutomationRunTerminalAutoClose,
  type ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../shared/orchestration/workers/worker-auto-close'
import type { AutomationRunTerminalIdentity } from './terminal-retirement/automation-run-terminal-observation'
import type {
  CloseAutomationRunTerminalInput,
  CloseAutomationRunTerminalResult
} from './terminal-retirement/close-automation-run-terminal'

export type TerminalAutoCloseHost = {
  now: () => number
  observeRunTerminal?: (
    expected: AutomationRunTerminalIdentity
  ) => { work: { state: 'idle' | 'busy' | 'unknown' } } | null
  closeRunTerminal?: (
    input: Omit<CloseAutomationRunTerminalInput, 'persistHistory'>
  ) => Promise<CloseAutomationRunTerminalResult>
  enableTerminalAutoClose?: boolean
}

const CLOSE_RETRY_MS = 15_000

export function terminalTimerKey(paneKey: string): string {
  return `terminal:${paneKey}`
}

export type TerminalAutoCloseContext = {
  host: TerminalAutoCloseHost
  stopped: boolean
  generation: number
  closing: Set<string>
  persistFailed: Set<string>
  timers: Map<string, ReturnType<typeof setTimeout>>
  runById(runId: string): ReadonlyAutomationRun | null
  writeTerminal(
    runId: string,
    lifecycle: AutomationRunTerminalAutoClose | null
  ): ReadonlyAutomationRun | null
  enqueuePersist(key: string): Promise<boolean>
  clearTimer(key: string): void
}

export function finishTerminalAutoClose(ctx: TerminalAutoCloseContext, runId: string): void {
  const run = ctx.runById(runId)
  const lifecycle = run?.terminalAutoClose
  if (
    ctx.host.enableTerminalAutoClose !== true ||
    ctx.stopped ||
    !run ||
    !lifecycle ||
    lifecycle.kept ||
    lifecycle.closesAt !== null ||
    !lifecycle.incarnationId ||
    !isFinalAutomationRunStatus(run.status) ||
    !ctx.host.observeRunTerminal ||
    !ctx.host.closeRunTerminal
  ) {
    return
  }
  const observed = ctx.host.observeRunTerminal({
    paneKey: lifecycle.paneKey,
    workspaceId: lifecycle.workspaceId,
    ptyId: lifecycle.ptyId,
    incarnationId: lifecycle.incarnationId,
    runId: run.id
  })
  if (observed?.work.state !== 'idle') {
    return
  }
  const now = ctx.host.now()
  const updated = ctx.writeTerminal(runId, {
    ...lifecycle,
    closesAt: now + WORKER_AUTO_CLOSE_GRACE_MS
  })
  if (updated) {
    scheduleTerminalAutoClose(ctx, updated)
    void ctx.enqueuePersist(lifecycle.paneKey).then((ok) => {
      if (!ok) {
        ctx.persistFailed.add(lifecycle.paneKey)
      }
    })
  }
}

export function scheduleTerminalAutoClose(
  ctx: TerminalAutoCloseContext,
  run: ReadonlyAutomationRun,
  minimumDelayMs = 0
): void {
  const lifecycle = run.terminalAutoClose
  if (!lifecycle) {
    return
  }
  const key = terminalTimerKey(lifecycle.paneKey)
  ctx.clearTimer(key)
  if (
    ctx.host.enableTerminalAutoClose !== true ||
    ctx.stopped ||
    lifecycle.kept ||
    lifecycle.closesAt === null
  ) {
    return
  }
  const runId = run.id
  const snapshot = lifecycle
  const timer = setTimeout(
    () => {
      ctx.timers.delete(key)
      void closeTerminalAutoClose(ctx, runId, snapshot)
    },
    Math.max(minimumDelayMs, lifecycle.closesAt - ctx.host.now())
  )
  ctx.timers.set(key, timer)
}

function terminalCloseStillWanted(
  ctx: TerminalAutoCloseContext,
  runId: string,
  snapshot: AutomationRunTerminalAutoClose
): boolean {
  const run = ctx.runById(runId)
  const lifecycle = run?.terminalAutoClose
  return (
    ctx.host.enableTerminalAutoClose === true &&
    !ctx.stopped &&
    run !== null &&
    isFinalAutomationRunStatus(run.status) &&
    lifecycle != null &&
    lifecycle.kept === false &&
    lifecycle.closesAt === snapshot.closesAt &&
    lifecycle.activityGeneration === snapshot.activityGeneration &&
    lifecycle.paneKey === snapshot.paneKey &&
    lifecycle.ptyId === snapshot.ptyId &&
    lifecycle.incarnationId === snapshot.incarnationId
  )
}

export async function sweepTerminalAutoClose(
  ctx: TerminalAutoCloseContext,
  runs: readonly ReadonlyAutomationRun[],
  finish: (runId: string) => void
): Promise<void> {
  if (ctx.host.enableTerminalAutoClose !== true) {
    return
  }
  for (const run of runs) {
    const lifecycle = run.terminalAutoClose
    if (!lifecycle || ctx.stopped) {
      continue
    }
    const key = terminalTimerKey(lifecycle.paneKey)
    if (lifecycle.kept || !isFinalAutomationRunStatus(run.status)) {
      ctx.clearTimer(key)
      continue
    }
    const observed = ctx.host.observeRunTerminal?.({
      paneKey: lifecycle.paneKey,
      workspaceId: lifecycle.workspaceId,
      ptyId: lifecycle.ptyId,
      incarnationId: lifecycle.incarnationId,
      runId: run.id
    })
    if (observed == null) {
      const historyState = run.terminalHistory?.state
      const replayable = historyState === 'archived' || historyState === 'stopped'
      if (!replayable || lifecycle.closesAt === null) {
        continue
      }
      if (lifecycle.closesAt <= ctx.host.now()) {
        if (!ctx.closing.has(key)) {
          await closeTerminalAutoClose(ctx, run.id, lifecycle)
        }
      } else {
        scheduleTerminalAutoClose(ctx, run)
      }
      continue
    }
    if (observed.work.state === 'busy') {
      ctx.clearTimer(key)
      if (lifecycle.closesAt !== null) {
        ctx.writeTerminal(run.id, {
          ...lifecycle,
          closesAt: null,
          activityGeneration: lifecycle.activityGeneration + 1
        })
      }
      continue
    }
    if (observed.work.state !== 'idle') {
      continue
    }
    if (lifecycle.closesAt === null) {
      ctx.clearTimer(key)
      finish(run.id)
    } else if (lifecycle.closesAt <= ctx.host.now()) {
      if (!ctx.closing.has(key)) {
        await closeTerminalAutoClose(ctx, run.id, lifecycle)
      }
    } else {
      scheduleTerminalAutoClose(ctx, run)
    }
  }
}

export async function closeTerminalAutoClose(
  ctx: TerminalAutoCloseContext,
  runId: string,
  snapshot: AutomationRunTerminalAutoClose
): Promise<void> {
  const key = terminalTimerKey(snapshot.paneKey)
  if (ctx.closing.has(key) || !terminalCloseStillWanted(ctx, runId, snapshot)) {
    return
  }
  if (!ctx.host.closeRunTerminal || !snapshot.incarnationId) {
    return
  }
  const generation = ctx.generation
  const active = () => !ctx.stopped && generation === ctx.generation
  ctx.closing.add(key)
  ctx.clearTimer(key)
  const current = ctx.runById(runId)
  if (!current || !active() || !terminalCloseStillWanted(ctx, runId, snapshot)) {
    ctx.closing.delete(key)
    return
  }
  try {
    const result = await ctx.host.closeRunTerminal({
      expected: {
        paneKey: snapshot.paneKey,
        workspaceId: snapshot.workspaceId,
        ptyId: snapshot.ptyId,
        incarnationId: snapshot.incarnationId,
        runId
      },
      run: current,
      wanted: () => active() && terminalCloseStillWanted(ctx, runId, snapshot)
    })
    if (!active()) {
      return
    }
    if (result.closed && result.retired) {
      ctx.writeTerminal(runId, null)
      return
    }
    if (!result.closed && result.reason.startsWith('work-')) {
      ctx.writeTerminal(runId, {
        ...snapshot,
        closesAt: null,
        activityGeneration: snapshot.activityGeneration + 1
      })
    }
  } catch (error) {
    console.warn('[automations] could not close a finished run terminal:', error)
  } finally {
    if (active()) {
      ctx.closing.delete(key)
      const latest = ctx.runById(runId)
      if (latest?.terminalAutoClose?.paneKey === snapshot.paneKey) {
        scheduleTerminalAutoClose(ctx, latest, CLOSE_RETRY_MS)
      }
    }
  }
}
