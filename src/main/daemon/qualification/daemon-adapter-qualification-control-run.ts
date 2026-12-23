import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { readKernelBootId } from './daemon-adapter-qualification-boot-id'
import { assertControlPlanSchedule, controlUnitName, type ControlPlan } from './daemon-adapter-qualification-control-plan'
import { type ControlBudget, CONTROL_CLEANUP_RESERVE_MS } from './daemon-adapter-qualification-control-budget'
import { ControlManager, type ControlUnitSnapshot } from './daemon-adapter-qualification-control-manager'
import {
  assertControlUidIdle, captureControlKernel, confirmControlKernel, observeControlCleanup,
  type KernelIdentity
} from './daemon-adapter-qualification-control-kernel'
import { preflightControlFiles, reserveControlEvidence } from './daemon-adapter-qualification-control-files'
import type { ControlReceipt } from './daemon-adapter-qualification-control-report'
import type { ManagerCall } from './daemon-adapter-qualification-system-bus'

const FAILURE_CODES = new Set([
  'control_deadline', 'control_policy', 'control_manager_identity', 'control_manager_environment',
  'control_unit_collision', 'control_kernel', 'control_process', 'control_cgroup',
  'control_uid_busy', 'control_files', 'control_evidence', 'control_cancelled',
  'control_fast_exit', 'control_exit', 'control_identity_changed', 'control_boot_changed'
])

export function controlFailureCode(error: unknown): string {
  return error instanceof QualificationAdmissionError && FAILURE_CODES.has(error.code)
    ? error.code : 'control_failed'
}

function requireControl(value: boolean, code: string): asserts value {
  if (!value) {
    throw new QualificationAdmissionError(code, code)
  }
}

export function controlTerminal(snapshot: ControlUnitSnapshot): boolean {
  return (snapshot.activeState === 'inactive' || snapshot.activeState === 'failed') &&
    snapshot.pid === 0 && snapshot.jobId === 0 &&
    (snapshot.subState === 'dead' || snapshot.subState === 'failed')
}

export function assertSameControlInvocation(
  expected: ControlUnitSnapshot,
  actual: ControlUnitSnapshot
): void {
  requireControl(expected.unitPath === actual.unitPath && expected.invocationId === actual.invocationId &&
    (expected.controlGroup === actual.controlGroup || controlTerminal(actual) && actual.controlGroup === '') &&
    (actual.pid === 0 || actual.pid === expected.pid), 'control_identity_changed')
}

export async function runInertControl(
  plan: ControlPlan,
  call: ManagerCall,
  budget: ControlBudget,
  cancelled: () => boolean = () => false
): Promise<ControlReceipt> {
  const check = (cleanup = false) => {
    budget.check(cleanup ? 0 : CONTROL_CLEANUP_RESERVE_MS)
    if (!cleanup && cancelled()) {
      throw new QualificationAdmissionError('control_cancelled', 'control_cancelled')
    }
  }
  check()
  const nowUnixMs = Date.now()
  assertControlPlanSchedule(plan, nowUnixMs)
  budget.limitToWallExpiry(plan.expiresAtUnixMs, nowUnixMs)
  await preflightControlFiles(plan, budget)
  check()
  await assertControlUidIdle(plan.workload.uid, budget)
  const manager = new ControlManager(plan, call, budget)
  await manager.preflight()
  check()
  const bootId = await budget.within(readKernelBootId(), CONTROL_CLEANUP_RESERVE_MS)
  const evidence = await reserveControlEvidence(plan, budget)
  const receipt: ControlReceipt = {
    schema: 'orca.daemon-adapter-qualification.inert-control/v1', runId: plan.runId,
    unitName: controlUnitName(plan), sourceCommit: plan.sourceCommit, bootId,
    outcome: 'incomplete', runtimeAvailability: 'unsupported', dependencies: null, failure: null, cleanupFailure: null,
    identity: null, startJob: null, stopJob: null, terminal: null, cleanup: null, accounting: null
  }
  let started = false
  let referenced = false
  let owned: ControlUnitSnapshot | null = null
  let kernel: KernelIdentity | null = null
  const checkBoot = async () => requireControl(
    await budget.within(readKernelBootId()) === bootId, 'control_boot_changed'
  )
  const capture = async () => {
    await checkBoot()
    const observed = await manager.snapshot()
    requireControl(observed.activeState === 'active' && observed.subState === 'running' &&
      observed.pid > 0 && observed.jobId === 0, 'control_fast_exit')
    const measured = await captureControlKernel(plan, observed.pid, observed.controlGroup, budget)
    await manager.assertPolicy(observed)
    receipt.dependencies = await manager.dependencies(observed)
    const after = await manager.snapshot()
    assertSameControlInvocation(observed, after)
    requireControl(after.activeState === 'active' && after.pid === observed.pid, 'control_fast_exit')
    const measuredAfter = await captureControlKernel(plan, observed.pid, observed.controlGroup, budget)
    requireControl(JSON.stringify(measuredAfter) === JSON.stringify(measured), 'control_identity_changed')
    owned = observed
    kernel = measured
    receipt.identity = { ...measured, invocationId: observed.invocationId, unitPath: observed.unitPath }
    await evidence.checkpoint(receipt)
  }
  try {
    await evidence.checkpoint(receipt)
    await evidence.append('preflight')
    await evidence.append('reserved')
    check()
    budget.check(CONTROL_CLEANUP_RESERVE_MS + 25_000)
    await manager.preflight()
    await assertControlUidIdle(plan.workload.uid, budget)
    await evidence.append('start_requested')
    started = true
    receipt.startJob = await manager.start()
    await evidence.append('start_requested', { job: receipt.startJob })
    await manager.reference()
    referenced = true
    while (!await manager.isActive()) {
      check()
      await budget.pause(100, CONTROL_CLEANUP_RESERVE_MS)
    }
    await capture()
    await evidence.append('observed_active')
    await evidence.append('observe_exit_or_stop')
    while (true) {
      check()
      await checkBoot()
      const snapshot = await manager.snapshot()
      assertSameControlInvocation(owned!, snapshot)
      if (controlTerminal(snapshot)) {
        receipt.terminal = { result: snapshot.result, execMainCode: snapshot.execMainCode,
          execMainStatus: snapshot.execMainStatus }
        requireControl(snapshot.result === 'success' && snapshot.execMainCode === 1 &&
          snapshot.execMainStatus === 0, 'control_exit')
        break
      }
      await budget.pause(200, CONTROL_CLEANUP_RESERVE_MS)
    }
  } catch (error) {
    receipt.failure = controlFailureCode(error)
  }
  budget.beginCleanup()
  manager.beginCleanup()
  if (started) {
    try {
      check(true)
      await checkBoot()
      if (!owned || !kernel) {
        // An ambiguous start is reconciled once under the exclusively reserved name.
        await capture()
        if (!referenced) {
          await manager.reference()
          referenced = true
        }
      }
      const identity = kernel!
      const expected = owned!
      let snapshot = await manager.snapshot()
      assertSameControlInvocation(expected, snapshot)
      if (!controlTerminal(snapshot)) {
        await checkBoot()
        await confirmControlKernel(plan, identity, budget)
        snapshot = await manager.snapshot()
        assertSameControlInvocation(expected, snapshot)
        if (!controlTerminal(snapshot)) {
          requireControl(snapshot.pid === identity.pid, 'control_identity_changed')
          await evidence.append('observe_exit_or_stop')
          await checkBoot()
          await confirmControlKernel(plan, identity, budget)
          const beforeStop = await manager.snapshot()
          assertSameControlInvocation(expected, beforeStop)
          requireControl(!controlTerminal(beforeStop) && beforeStop.pid === identity.pid, 'control_identity_changed')
          receipt.stopJob = await manager.stop()
          await evidence.append('observe_exit_or_stop', { job: receipt.stopJob })
        }
      }
      while (!controlTerminal(snapshot)) {
        await budget.pause(200)
        await checkBoot()
        snapshot = await manager.snapshot()
        assertSameControlInvocation(expected, snapshot)
      }
      receipt.terminal = { result: snapshot.result, execMainCode: snapshot.execMainCode,
        execMainStatus: snapshot.execMainStatus }
      requireControl(referenced, 'control_identity_changed')
      receipt.cleanup = await observeControlCleanup(plan, identity, budget)
      await checkBoot()
      const terminal = await manager.snapshot()
      assertSameControlInvocation(expected, terminal)
      requireControl(controlTerminal(terminal), 'control_identity_changed')
      receipt.accounting = await manager.accounting(terminal)
      await evidence.checkpoint(receipt)
      await evidence.append('cleanup_observed')
      if (receipt.failure === null && terminal.result === 'success' && terminal.execMainCode === 1 &&
          terminal.execMainStatus === 0) {
        receipt.outcome = 'normal_exit_cleanup_observed'
      }
    } catch (error) {
      receipt.cleanupFailure = controlFailureCode(error)
    }
  }
  await evidence.append('finalized')
  await evidence.finalize(receipt)
  if (referenced) {
    await manager.unreference()
  }
  return receipt
}
