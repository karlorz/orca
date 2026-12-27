import {
  isFinalAutomationRunStatus,
  type ReadonlyAutomationRun
} from '../../shared/automations/history/automation-run'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '../../shared/orchestration/workers/worker-auto-close'
import {
  closeTerminalAutoClose,
  scheduleTerminalAutoClose,
  terminalAutoCloseEligible,
  terminalTimerKey,
  type TerminalAutoCloseContext
} from './automation-run-terminal-auto-close'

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
      if (
        reset &&
        (await ctx.persistTerminal(lifecycle.paneKey)) &&
        !ctx.stopped &&
        ctx.runById(run.id)?.terminalAutoClose === reset.terminalAutoClose
      ) {
        scheduleTerminalAutoClose(ctx, reset)
      }
      continue
    }
    if (ctx.persistFailed.has(key)) {
      const saved = await ctx.persistTerminal(lifecycle.paneKey)
      const latest = ctx.runById(run.id)?.terminalAutoClose
      if (latest !== lifecycle) {
        continue
      }
      if (!saved || ctx.stopped) {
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
