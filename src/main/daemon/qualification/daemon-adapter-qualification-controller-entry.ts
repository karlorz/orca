import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { ControlBudget, CONTROL_CLEANUP_RESERVE_MS } from './daemon-adapter-qualification-control-budget'
import { CONTROL_TOTAL_MS, CONTROL_MAX_INPUT_BYTES, parseControlPlan } from './daemon-adapter-qualification-control-plan'
import { runInertControl } from './daemon-adapter-qualification-control-run'
import { refuseInheritedProductionIdentity } from './daemon-adapter-qualification-isolation'
import { readInheritedAdmissionBytes, readProcessStdinCapped, parseInheritedAdmissionJson } from './daemon-adapter-qualification-stdin'
import { openSystemManagerBus } from './daemon-adapter-qualification-system-bus'

export async function runControlEntry(argv: string[]): Promise<number> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.geteuid?.() !== 0 ||
      argv.length !== 1 || argv[0] !== '--inert-normal-exit' || process.stdin.isTTY) {
    throw new QualificationAdmissionError('control_entry', 'control_entry')
  }
  refuseInheritedProductionIdentity(process.env)
  if (process.env.NODE_OPTIONS || process.env.NODE_PATH || process.env.LD_PRELOAD || process.env.LD_LIBRARY_PATH) {
    throw new QualificationAdmissionError('control_entry', 'control_entry')
  }
  const budget = new ControlBudget(CONTROL_TOTAL_MS)
  const bytes = await readInheritedAdmissionBytes({ mode: 'data', read: readProcessStdinCapped, deadlineMs: 5_000 }, CONTROL_MAX_INPUT_BYTES)
  if (!bytes) {
    throw new QualificationAdmissionError('control_entry', 'control_entry')
  }
  const plan = parseControlPlan(parseInheritedAdmissionJson(bytes))
  const bus = await budget.within(openSystemManagerBus({
    uid: 0, timeoutMs: Math.min(2_000, budget.check(CONTROL_CLEANUP_RESERVE_MS))
  }), CONTROL_CLEANUP_RESERVE_MS)
  let cancelled = false
  const cancel = () => { cancelled = true }
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  try {
    const receipt = await runInertControl(plan, bus.call, budget, () => cancelled)
    return receipt.outcome === 'normal_exit_cleanup_observed' ? 0 : 2
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
    bus.close()
  }
}

if (!process.env.VITEST && !process.env.ORCA_DAEMON_ENTRY_LOAD_CHECK) {
  void runControlEntry(process.argv.slice(2)).then(
    (code) => { process.exitCode = code },
    () => {
      process.stdin.destroy()
      process.exitCode = 2
    }
  )
}
