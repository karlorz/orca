import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import {
  QUALIFICATION_CPU_MAX,
  QUALIFICATION_MEMORY_MAX_BYTES,
  QUALIFICATION_TOTAL_BUDGET_MS,
  type QualificationCase,
  type QualificationEvidenceSource
} from './daemon-adapter-qualification-types'

/** systemd.service / systemd.kill / systemd.resource-control fields the controller must read back. */
export type ControllerUnitObservation = {
  type: 'exec'
  runtimeMaxSec: number
  runtimeRandomizedExtraSec: 0
  restart: 'no'
  killMode: 'control-group'
  sendSigkill: true
  timeoutStopSec: number
  execStop: null
  execStopPost: null
  cpuQuotaPercent: number
  memoryMaxBytes: number
  memorySwapMaxBytes: 0
  tasksMax: number
  controlGroup: string
  invocationId: string
  bootId: string
}

export type ControllerArtifactObservation = {
  candidateSha256: string
  legacySha256: string
  sourceCommit: string
  entryId: string
  protocolVersions: { legacy: number; current: number }
}

export type ControllerProcessRole = 'entry' | 'legacy_daemon' | 'current_daemon' | 'synthetic_shell'

export type ControllerProcessObservation = {
  role: ControllerProcessRole
  pid: number
  startTicks: string
  argv0: string
  controlGroup: string
  invocationId: string
  ptyPath?: string
}

export type ControllerAdmissionObservation = {
  evidenceSource: QualificationEvidenceSource
  unit: ControllerUnitObservation
  artifacts: ControllerArtifactObservation
  processes: readonly ControllerProcessObservation[]
  nowUnixMs: number
  activationUnixMs: number
  startupBudgetMs: number
  monotonicActivationMs?: number
  monotonicNowMs?: number
}

export type ControllerAdmissionExpected = {
  artifacts: ControllerArtifactObservation
  case: QualificationCase
  session: {
    sessionId: string
    incarnationId: string
    pid: number
    startTicks: string
    ptyPath: string
  }
  isolationCgroup: string
  createdAtUnixMs: number
  expiresAtUnixMs: number
}

export type ControllerTransport =
  | { status: 'unsupported'; reason: string; evidenceSource: 'absent' }
  | { status: 'observed'; observation: ControllerAdmissionObservation }

const MAX_TIMEOUT_STOP_SEC = 60
const ID_RE = /^[0-9a-f-]{32,36}$/i

export function openControllerTransport(): ControllerTransport {
  return {
    status: 'unsupported',
    evidenceSource: 'absent',
    reason: 'not_controller_trust:observeLiveManager_required'
  }
}

export function controllerRuntimeCapability(): { admitsRuntime: false; reason: string } {
  return {
    admitsRuntime: false,
    reason: 'cloud01_inert_proof_absent'
  }
}

export function controllerAdmissionAdmitsRuntime(
  _observation?: ControllerAdmissionObservation
): boolean {
  return controllerRuntimeCapability().admitsRuntime
}

function requireSafePositiveInt(value: unknown, code: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value) || value <= 0) {
    throw new QualificationAdmissionError(code, code)
  }
  return value
}

function requireSafeNonNegativeInt(value: unknown, code: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value) || value < 0) {
    throw new QualificationAdmissionError(code, code)
  }
  return value
}

function requiredRoles(qualCase: QualificationCase): readonly ControllerProcessRole[] {
  return qualCase === 'declined-handover'
    ? ['entry', 'legacy_daemon', 'current_daemon', 'synthetic_shell']
    : ['entry', 'legacy_daemon', 'synthetic_shell']
}

export function validateControllerAdmission(
  observation: ControllerAdmissionObservation,
  expected: ControllerAdmissionExpected
): { ok: true } {
  if (observation.evidenceSource === 'absent') {
    throw new QualificationAdmissionError('controller_absent', 'controller_absent')
  }
  if (observation.evidenceSource !== 'test_seam' && observation.evidenceSource !== 'controller_manager') {
    throw new QualificationAdmissionError('controller_evidence_source', 'controller_evidence_source')
  }
  const { unit, artifacts, processes } = observation
  if (unit.type !== 'exec') {
    throw new QualificationAdmissionError('unit_type', 'unit_type')
  }
  const runtimeMaxSec = requireSafePositiveInt(unit.runtimeMaxSec, 'runtime_max_unbounded')
  const timeoutStopSec = requireSafePositiveInt(unit.timeoutStopSec, 'timeout_stop_unbounded')
  const startupBudgetMs = requireSafeNonNegativeInt(observation.startupBudgetMs, 'startup_budget')
  if (timeoutStopSec > MAX_TIMEOUT_STOP_SEC) {
    throw new QualificationAdmissionError('timeout_stop_oversized', 'timeout_stop_oversized')
  }
  if (runtimeMaxSec * 1000 + timeoutStopSec * 1000 + startupBudgetMs > QUALIFICATION_TOTAL_BUDGET_MS) {
    throw new QualificationAdmissionError('runtime_stop_startup_exceeds_budget', 'runtime_stop_startup_exceeds_budget')
  }
  if (unit.runtimeRandomizedExtraSec !== 0 || unit.restart !== 'no') {
    throw new QualificationAdmissionError('unit_restart_policy', 'unit_restart_policy')
  }
  if (unit.killMode !== 'control-group' || unit.sendSigkill !== true) {
    throw new QualificationAdmissionError('unit_kill_mode', 'unit_kill_mode')
  }
  if (unit.execStop !== null || unit.execStopPost !== null) {
    throw new QualificationAdmissionError('exec_stop_forbidden', 'exec_stop_forbidden')
  }
  const cpuQuotaPercent = requireSafePositiveInt(unit.cpuQuotaPercent, 'cpu_quota')
  if (cpuQuotaPercent > QUALIFICATION_CPU_MAX * 100) {
    throw new QualificationAdmissionError('cpu_quota', 'cpu_quota')
  }
  const memoryMaxBytes = requireSafePositiveInt(unit.memoryMaxBytes, 'memory_max')
  if (memoryMaxBytes > QUALIFICATION_MEMORY_MAX_BYTES) {
    throw new QualificationAdmissionError('memory_max', 'memory_max')
  }
  if (unit.memorySwapMaxBytes !== 0) {
    throw new QualificationAdmissionError('memory_swap_nonzero', 'memory_swap_nonzero')
  }
  requireSafePositiveInt(unit.tasksMax, 'tasks_max_unbounded')
  if (!unit.controlGroup.startsWith('/') || unit.controlGroup.includes('..')) {
    throw new QualificationAdmissionError('control_group', 'control_group')
  }
  if (unit.controlGroup !== expected.isolationCgroup) {
    throw new QualificationAdmissionError('control_group_mismatch', 'control_group_mismatch')
  }
  if (!ID_RE.test(unit.invocationId) || !ID_RE.test(unit.bootId)) {
    throw new QualificationAdmissionError('invocation_or_boot_id', 'invocation_or_boot_id')
  }
  if (
    artifacts.candidateSha256 !== expected.artifacts.candidateSha256 ||
    artifacts.legacySha256 !== expected.artifacts.legacySha256 ||
    artifacts.sourceCommit !== expected.artifacts.sourceCommit ||
    artifacts.entryId !== expected.artifacts.entryId ||
    artifacts.protocolVersions.legacy !== expected.artifacts.protocolVersions.legacy ||
    artifacts.protocolVersions.current !== expected.artifacts.protocolVersions.current
  ) {
    throw new QualificationAdmissionError('artifact_identity_mismatch', 'artifact_identity_mismatch')
  }
  const nowUnixMs = requireSafePositiveInt(observation.nowUnixMs, 'now_unix_ms')
  const activationUnixMs = requireSafePositiveInt(observation.activationUnixMs, 'activation_unix_ms')
  const createdAtUnixMs = requireSafePositiveInt(expected.createdAtUnixMs, 'created_at')
  const expiresAtUnixMs = requireSafePositiveInt(expected.expiresAtUnixMs, 'expires_at')
  const monoNow = requireSafeNonNegativeInt(observation.monotonicNowMs, 'monotonic_now')
  const monoAct = requireSafeNonNegativeInt(observation.monotonicActivationMs, 'monotonic_activation')
  if (monoNow < monoAct) {
    throw new QualificationAdmissionError('monotonic_before_activation', 'monotonic_before_activation')
  }
  if (monoNow - monoAct > QUALIFICATION_TOTAL_BUDGET_MS) {
    throw new QualificationAdmissionError('monotonic_elapsed', 'monotonic_elapsed')
  }
  const derivedActivationUnixMs = nowUnixMs - (monoNow - monoAct)
  if (derivedActivationUnixMs !== activationUnixMs) {
    throw new QualificationAdmissionError('activation_conversion_mismatch', 'activation_conversion_mismatch')
  }
  if (nowUnixMs < activationUnixMs) {
    throw new QualificationAdmissionError('observation_before_activation', 'observation_before_activation')
  }
  if (nowUnixMs - activationUnixMs > QUALIFICATION_TOTAL_BUDGET_MS) {
    throw new QualificationAdmissionError('controller_deadline_expired', 'controller_deadline_expired')
  }
  if (activationUnixMs < createdAtUnixMs || activationUnixMs >= expiresAtUnixMs || nowUnixMs >= expiresAtUnixMs) {
    throw new QualificationAdmissionError('activation_outside_manifest', 'activation_outside_manifest')
  }
  const roles = processes.map((process) => process.role)
  if (new Set(roles).size !== roles.length) {
    throw new QualificationAdmissionError('duplicate_process_role', 'duplicate_process_role')
  }
  const required = requiredRoles(expected.case)
  if (roles.length !== required.length || required.some((role) => !roles.includes(role))) {
    throw new QualificationAdmissionError('process_set_incomplete', 'process_set_incomplete')
  }
  const byRole = new Map(processes.map((process) => [process.role, process]))
  for (const process of processes) {
    requireSafePositiveInt(process.pid, 'process_pid')
    if (process.controlGroup !== unit.controlGroup) {
      throw new QualificationAdmissionError('process_cgroup_mismatch', 'process_cgroup_mismatch')
    }
    if (process.invocationId !== unit.invocationId) {
      throw new QualificationAdmissionError('process_invocation_mismatch', 'process_invocation_mismatch')
    }
    if (!/^\d{1,20}$/.test(process.startTicks)) {
      throw new QualificationAdmissionError('process_identity_unreadable', 'process_identity_unreadable')
    }
  }
  const shell = byRole.get('synthetic_shell')!
  if (
    shell.pid !== expected.session.pid ||
    shell.startTicks !== expected.session.startTicks ||
    shell.ptyPath !== expected.session.ptyPath
  ) {
    throw new QualificationAdmissionError('session_identity_mismatch', 'session_identity_mismatch')
  }
  if (!shell.ptyPath || !/^\/dev\/pts\/\d+$/.test(shell.ptyPath)) {
    throw new QualificationAdmissionError('shell_pty_unobserved', 'shell_pty_unobserved')
  }
  return { ok: true }
}
