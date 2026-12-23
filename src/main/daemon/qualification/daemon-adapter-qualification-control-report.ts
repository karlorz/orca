import type { ControlPlan } from './daemon-adapter-qualification-control-plan'
import { controlUnitName } from './daemon-adapter-qualification-control-plan'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export type ControlState = 'preflight' | 'reserved' | 'start_requested' | 'observed_active' | 'observe_exit_or_stop' | 'cleanup_observed' | 'finalized'
export type ControlDetail = { job?: string }
export type ControlReceipt = {
  schema: 'orca.daemon-adapter-qualification.inert-control/v1'
  runId: string; unitName: string; sourceCommit: string; bootId: string
  outcome: 'normal_exit_cleanup_observed' | 'incomplete'
  runtimeAvailability: 'unsupported'
  dependencies: string[] | null
  failure: string | null; cleanupFailure: string | null
  identity: null | { pid: number; startTicks: string; exe: string; controlGroup: string; cgroupInode: string; uid: number; invocationId: string; unitPath: string }
  startJob: string | null; stopJob: string | null
  terminal: null | { result: string; execMainCode: number; execMainStatus: number }
  cleanup: null | { empty: true; cgroupPresent: boolean; cgroupInode: string }
  accounting: null | { cpuUsageNSec: string; memoryPeakBytes: string; activeEnterUSec: string; inactiveEnterUSec: string }
}

const STATES: ControlState[] = ['preflight', 'reserved', 'start_requested', 'observed_active', 'observe_exit_or_stop', 'cleanup_observed', 'finalized']
const CODES = new Set(['control_failed', 'control_deadline', 'control_policy', 'control_manager_identity',
  'control_manager_environment', 'control_unit_collision', 'control_kernel', 'control_process', 'control_cgroup',
  'control_uid_busy', 'control_files', 'control_evidence', 'control_cancelled', 'control_fast_exit',
  'control_exit', 'control_identity_changed', 'control_boot_changed'])
const JOB = /^\/org\/freedesktop\/systemd1\/job\/[1-9][0-9]*$/
function refuse(): never {
  throw new QualificationAdmissionError('control_evidence', 'control_evidence')
}

export function controlJournalLine(state: ControlState, detail: ControlDetail = {}): Buffer {
  if (!STATES.includes(state) || Object.keys(detail).some((key) => key !== 'job') ||
      detail.job !== undefined && !JOB.test(detail.job)) {
    refuse()
  }
  return Buffer.from(`${JSON.stringify({ state, ...detail })}\n`)
}

export function controlReceiptBytes(plan: ControlPlan, receipt: ControlReceipt): Buffer {
  if (receipt.schema !== 'orca.daemon-adapter-qualification.inert-control/v1' || receipt.runId !== plan.runId ||
      receipt.sourceCommit !== plan.sourceCommit || receipt.unitName !== controlUnitName(plan) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(receipt.bootId) ||
      receipt.runtimeAvailability !== 'unsupported' ||
      !['normal_exit_cleanup_observed', 'incomplete'].includes(receipt.outcome)) {
    refuse()
  }
  const dependencies = receipt.dependencies
  if (dependencies && (dependencies.length > 128 || dependencies.some((name) =>
    typeof name !== 'string' || !/^[A-Za-z0-9_.@:-]{1,255}$/.test(name)))) {
    refuse()
  }
  const failure = receipt.failure === null ? null : CODES.has(receipt.failure) ? receipt.failure : 'control_failed'
  const cleanupFailure = receipt.cleanupFailure === null ? null : CODES.has(receipt.cleanupFailure) ? receipt.cleanupFailure : 'control_failed'
  const identity = receipt.identity
  if (identity && (!Number.isSafeInteger(identity.pid) || identity.pid <= 0 || !/^[0-9]{1,20}$/.test(identity.startTicks) ||
      !/^[0-9]{1,20}$/.test(identity.cgroupInode) || identity.exe !== `${plan.artifacts.directory}/node` ||
      identity.uid !== plan.workload.uid || identity.controlGroup !== `/system.slice/${controlUnitName(plan)}` ||
      !/^[0-9a-f]{32}$/.test(identity.invocationId) || /^0+$/.test(identity.invocationId) ||
      !/^\/org\/freedesktop\/systemd1\/unit\/[A-Za-z0-9_]{1,512}$/.test(identity.unitPath))) {
    refuse()
  }
  for (const job of [receipt.startJob, receipt.stopJob]) {
    if (job !== null && !JOB.test(job)) {
      refuse()
    }
  }
  const terminal = receipt.terminal
  if (terminal && (!['success', 'exit-code', 'signal', 'core-dump', 'timeout', 'resources', 'protocol', 'start-limit-hit', 'oom-kill', 'exec-condition', 'watchdog'].includes(terminal.result) ||
      !Number.isSafeInteger(terminal.execMainCode) || terminal.execMainCode < 0 || terminal.execMainCode > 3 ||
      !Number.isSafeInteger(terminal.execMainStatus) || terminal.execMainStatus < 0 || terminal.execMainStatus > 255)) {
    refuse()
  }
  const cleanup = receipt.cleanup
  if (cleanup && (cleanup.empty !== true || typeof cleanup.cgroupPresent !== 'boolean' ||
      cleanup.cgroupInode !== identity?.cgroupInode)) {
    refuse()
  }
  const accounting = receipt.accounting
  if (accounting && [accounting.cpuUsageNSec, accounting.memoryPeakBytes, accounting.activeEnterUSec, accounting.inactiveEnterUSec]
    .some((value) => typeof value !== 'string' || !/^[0-9]{1,20}$/.test(value))) {
    refuse()
  }
  if (receipt.outcome === 'normal_exit_cleanup_observed' && (!identity || !cleanup || !accounting || failure || cleanupFailure ||
      terminal?.result !== 'success' || terminal.execMainCode !== 1 || terminal.execMainStatus !== 0)) {
    refuse()
  }
  return Buffer.from(`${JSON.stringify({
    schema: receipt.schema, runId: plan.runId, unitName: controlUnitName(plan), sourceCommit: plan.sourceCommit,
    bootId: receipt.bootId, outcome: receipt.outcome, runtimeAvailability: 'unsupported', failure, cleanupFailure,
    dependencies: dependencies ? [...dependencies] : null,
    artifactSetSha256: plan.artifacts.artifactSetSha256,
    probeSha256: plan.artifacts.files.find((file) => file.name === 'daemon-adapter-qualification-inert-entry.js')?.sha256,
    expiresAtUnixMs: plan.expiresAtUnixMs,
    policy: { runtimeMaxMs: 30_000, stopTimeoutMs: 5_000, cpuMax: 1, memoryMaxBytes: 1_073_741_824, swapMaxBytes: 0, tasksMax: 64 },
    identity: identity ? { pid: identity.pid, startTicks: identity.startTicks, exe: identity.exe,
      controlGroup: identity.controlGroup, cgroupInode: identity.cgroupInode, uid: identity.uid,
      invocationId: identity.invocationId, unitPath: identity.unitPath } : null,
    startJob: receipt.startJob, stopJob: receipt.stopJob,
    terminal: terminal ? { result: terminal.result, execMainCode: terminal.execMainCode, execMainStatus: terminal.execMainStatus } : null,
    cleanup: cleanup ? { empty: true, cgroupPresent: cleanup.cgroupPresent, cgroupInode: cleanup.cgroupInode } : null,
    accounting: accounting ? { cpuUsageNSec: accounting.cpuUsageNSec, memoryPeakBytes: accounting.memoryPeakBytes,
      activeEnterUSec: accounting.activeEnterUSec, inactiveEnterUSec: accounting.inactiveEnterUSec } : null
  })}\n`)
}
