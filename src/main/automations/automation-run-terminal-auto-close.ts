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
  isRunTerminalEligible?: (expected: AutomationRunTerminalIdentity) => boolean
}

const CLOSE_RETRY_MS = 15_000

export function terminalAutoCloseEligible(
  host: Pick<TerminalAutoCloseHost, 'enableTerminalAutoClose' | 'isRunTerminalEligible'>,
  lifecycle: Pick<
    AutomationRunTerminalAutoClose,
    'paneKey' | 'ptyId' | 'incarnationId' | 'workspaceId'
  >
): boolean {
  return (
    host.enableTerminalAutoClose === true &&
    host.isRunTerminalEligible?.({
      paneKey: lifecycle.paneKey,
      workspaceId: lifecycle.workspaceId,
      ptyId: lifecycle.ptyId,
      incarnationId: lifecycle.incarnationId
    }) === true
  )
}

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
  persistTerminal(paneKey: string): Promise<boolean>
  clearTimer(key: string): void
}

export function finishTerminalAutoClose(ctx: TerminalAutoCloseContext, runId: string): void {
  const run = ctx.runById(runId)
  const lifecycle = run?.terminalAutoClose
  if (
    !run ||
    !lifecycle ||
    !terminalAutoCloseEligible(ctx.host, lifecycle) ||
    ctx.stopped ||
    lifecycle.kept ||
    ctx.persistFailed.has(terminalTimerKey(lifecycle.paneKey)) ||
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
    closesAt: now + WORKER_AUTO_CLOSE_GRACE_MS,
    firstEnableGraceVersion: 1
  })
  if (updated) {
    scheduleTerminalAutoClose(ctx, updated)
    void ctx.persistTerminal(lifecycle.paneKey)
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
    !terminalAutoCloseEligible(ctx.host, lifecycle) ||
    ctx.stopped ||
    lifecycle.kept ||
    lifecycle.firstEnableGraceVersion !== 1 ||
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
    lifecycle != null &&
    terminalAutoCloseEligible(ctx.host, lifecycle) &&
    !ctx.stopped &&
    run !== null &&
    isFinalAutomationRunStatus(run.status) &&
    lifecycle.kept === false &&
    lifecycle.firstEnableGraceVersion === 1 &&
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
  for (const candidate of runs) {
    const run = ctx.runById(candidate.id)
    if (!run) {
      continue
    }
    const lifecycle = run.terminalAutoClose
    if (!lifecycle || ctx.stopped || !terminalAutoCloseEligible(ctx.host, lifecycle)) {
      continue
    }
    const key = terminalTimerKey(lifecycle.paneKey)
    const observed = ctx.host.observeRunTerminal?.({
      paneKey: lifecycle.paneKey,
      workspaceId: lifecycle.workspaceId,
      ptyId: lifecycle.ptyId,
      incarnationId: lifecycle.incarnationId,
      runId: run.id
    })
    if (lifecycle.firstEnableGraceVersion !== 1 && lifecycle.closesAt !== null) {
      ctx.clearTimer(key)
      const replayable =
        observed == null &&
        (run.terminalHistory?.state === 'archived' || run.terminalHistory?.state === 'stopped')
      const reset = ctx.writeTerminal(run.id, {
        ...lifecycle,
        closesAt:
          !lifecycle.kept &&
          isFinalAutomationRunStatus(run.status) &&
          (observed?.work.state === 'idle' || replayable)
            ? ctx.host.now() + WORKER_AUTO_CLOSE_GRACE_MS
            : null,
        activityGeneration:
          lifecycle.activityGeneration + (observed?.work.state === 'busy' ? 1 : 0),
        firstEnableGraceVersion: 1
      })
      ctx.persistFailed.add(key)
      if (reset && (await ctx.persistTerminal(lifecycle.paneKey))) {
        scheduleTerminalAutoClose(ctx, reset)
      }
      continue
    }
    if (ctx.persistFailed.has(key)) {
      const saved = await ctx.persistTerminal(lifecycle.paneKey)
      const latest = ctx.runById(run.id)?.terminalAutoClose
      if (!saved || latest !== lifecycle || ctx.stopped) {
        ctx.clearTimer(key)
        continue
      }
    }
    if (lifecycle.kept || !isFinalAutomationRunStatus(run.status)) {
      ctx.clearTimer(key)
      continue
    }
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
        const reset = ctx.writeTerminal(run.id, {
          ...lifecycle,
          closesAt: null,
          activityGeneration: lifecycle.activityGeneration + 1
        })
        ctx.persistFailed.add(key)
        if (reset) {
          await ctx.persistTerminal(lifecycle.paneKey)
        }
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
    if (
      !(await ctx.persistTerminal(snapshot.paneKey)) ||
      !terminalCloseStillWanted(ctx, runId, snapshot)
    ) {
      return
    }
    const durable = ctx.runById(runId)
    if (!durable) {
      return
    }
    const result = await ctx.host.closeRunTerminal({
      expected: {
        paneKey: snapshot.paneKey,
        workspaceId: snapshot.workspaceId,
        ptyId: snapshot.ptyId,
        incarnationId: snapshot.incarnationId,
        runId
      },
      run: durable,
      wanted: () =>
        active() &&
        !ctx.persistFailed.has(key) &&
        terminalCloseStillWanted(ctx, runId, snapshot)
    })
    if (!active()) {
      return
    }
    if (result.closed && result.retired) {
      ctx.writeTerminal(runId, null)
      return
    }
    if (!result.closed && result.reason.startsWith('work-')) {
      const latest = ctx.runById(runId)
      const lifecycle = latest?.terminalAutoClose
      if (lifecycle && terminalCloseStillWanted(ctx, runId, snapshot)) {
        const reset = ctx.writeTerminal(runId, {
          ...lifecycle,
          closesAt: null,
          activityGeneration: lifecycle.activityGeneration + 1
        })
        ctx.persistFailed.add(key)
        if (reset) {
          await ctx.persistTerminal(lifecycle.paneKey)
        }
      }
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
