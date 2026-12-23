import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export const CONTROL_PLAN_SCHEMA = 'orca.daemon-adapter-qualification.control-plan/v1'
export const CONTROL_TOTAL_MS = 90_000
export const CONTROL_PROBE_MS = 15_000
export const CONTROL_MAX_INPUT_BYTES = 65_536
export type ControlPlan = {
  schema: typeof CONTROL_PLAN_SCHEMA
  mode: 'inert-normal-exit'
  runId: string
  sourceCommit: string
  createdAtUnixMs: number
  expiresAtUnixMs: number
  workload: { user: string; uid: number; gid: number }
  artifacts: { directory: string; artifactSetSha256: string; files: { name: string; sha256: string }[] }
  evidenceDirectory: string
}

function invalid(): never {
  throw new QualificationAdmissionError('control_plan', 'control_plan')
}

export function exactControlObject(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalid()
  }
  const object = value as Record<string, unknown>
  const actual = Object.keys(object)
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) {
    invalid()
  }
  return object
}

function hex(value: unknown, length: number): string {
  if (typeof value !== 'string' || !new RegExp(`^[0-9a-f]{${length}}$`).test(value)) {
    invalid()
  }
  return value
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid()
  }
  return value
}

export function parseControlPlan(value: unknown): ControlPlan {
  const plan = exactControlObject(value, [
    'schema', 'mode', 'runId', 'sourceCommit', 'createdAtUnixMs', 'expiresAtUnixMs',
    'workload', 'artifacts', 'evidenceDirectory'
  ])
  if (plan.schema !== CONTROL_PLAN_SCHEMA || plan.mode !== 'inert-normal-exit') {
    invalid()
  }
  const runId = hex(plan.runId, 32)
  const sourceCommit = hex(plan.sourceCommit, 40)
  const createdAtUnixMs = integer(plan.createdAtUnixMs, 1, Number.MAX_SAFE_INTEGER - CONTROL_TOTAL_MS)
  const expiresAtUnixMs = integer(plan.expiresAtUnixMs, 1, Number.MAX_SAFE_INTEGER)
  if (expiresAtUnixMs !== createdAtUnixMs + CONTROL_TOTAL_MS) {
    invalid()
  }
  const workload = exactControlObject(plan.workload, ['user', 'uid', 'gid'])
  const user = `orca-q156-${runId.slice(0, 8)}`
  if (workload.user !== user) {
    invalid()
  }
  const uid = integer(workload.uid, 1001, 60000)
  const gid = integer(workload.gid, 1001, 60000)
  const artifacts = exactControlObject(plan.artifacts, ['directory', 'artifactSetSha256', 'files'])
  const artifactSetSha256 = hex(artifacts.artifactSetSha256, 64)
  const directory = `/opt/orca-qualification-156/${artifactSetSha256}`
  if (artifacts.directory !== directory || !Array.isArray(artifacts.files) ||
      artifacts.files.length < 3 || artifacts.files.length > 128) {
    invalid()
  }
  let previous = ''
  const files = artifacts.files.map((value) => {
    const file = exactControlObject(value, ['name', 'sha256'])
    const name = file.name
    if (typeof name !== 'string' || name.length > 160 || name <= previous ||
        !/^(?:node|daemon-adapter-qualification-(?:controller|inert)-entry\.js|chunks\/node-[A-Za-z0-9_-]+\.js)$/.test(name)) {
      invalid()
    }
    previous = name
    return { name, sha256: hex(file.sha256, 64) }
  })
  for (const required of ['node', 'daemon-adapter-qualification-controller-entry.js', 'daemon-adapter-qualification-inert-entry.js']) {
    if (!files.some((file) => file.name === required)) {
      invalid()
    }
  }
  const evidenceDirectory = `/var/lib/orca-qualification-156/evidence/${runId}`
  if (plan.evidenceDirectory !== evidenceDirectory) {
    invalid()
  }
  return { schema: CONTROL_PLAN_SCHEMA, mode: 'inert-normal-exit', runId, sourceCommit,
    createdAtUnixMs, expiresAtUnixMs, workload: { user, uid, gid },
    artifacts: { directory, artifactSetSha256, files }, evidenceDirectory }
}

export function assertControlPlanSchedule(plan: ControlPlan, nowUnixMs: number): void {
  if (!Number.isSafeInteger(nowUnixMs) || nowUnixMs < plan.createdAtUnixMs ||
      plan.expiresAtUnixMs - nowUnixMs < 80_000) {
    invalid()
  }
}

export function controlUnitName(plan: ControlPlan): string {
  return `orca-qual-156-${plan.runId}.service`
}

export function controlProbeArgv(plan: ControlPlan): string[] {
  return [`${plan.artifacts.directory}/node`,
    `${plan.artifacts.directory}/daemon-adapter-qualification-inert-entry.js`, '--inert-normal-exit']
}
