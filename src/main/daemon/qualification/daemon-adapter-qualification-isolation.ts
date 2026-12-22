import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import {
  QUALIFICATION_CPU_MAX,
  QUALIFICATION_MEMORY_MAX_BYTES,
  type QualificationIsolationSpec
} from './daemon-adapter-qualification-types'

export type IsolationPaths = {
  procRoot: string
  cgroupFsRoot: string
}

const DEFAULT_PATHS: IsolationPaths = {
  procRoot: '/proc',
  cgroupFsRoot: '/sys/fs/cgroup'
}

function cgroupPathFromProcLine(line: string): string {
  return line.split(':').slice(2).join(':').trim()
}

async function readText(path: string, code: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    throw new QualificationAdmissionError(code, code)
  }
}

function parseCpuMax(raw: string): number {
  const [quota, period] = raw.trim().split(/\s+/)
  if (!quota || !period) {
    throw new QualificationAdmissionError('cpu_max_unreadable', 'cpu_max_unreadable')
  }
  if (quota === 'max') {
    throw new QualificationAdmissionError('cpu_unlimited', 'cpu_unlimited')
  }
  const quotaN = Number(quota)
  const periodN = Number(period)
  if (!Number.isFinite(quotaN) || !Number.isFinite(periodN) || periodN <= 0 || quotaN < 0) {
    throw new QualificationAdmissionError('cpu_max_unreadable', 'cpu_max_unreadable')
  }
  return quotaN / periodN
}

function parseCgroupLimit(raw: string, unlimitedCode: string, unreadableCode: string): number {
  const value = raw.trim()
  if (value === 'max') {
    throw new QualificationAdmissionError(unlimitedCode, unlimitedCode)
  }
  if (!/^\d+$/.test(value)) {
    throw new QualificationAdmissionError(unreadableCode, unreadableCode)
  }
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new QualificationAdmissionError(unreadableCode, unreadableCode)
  }
  return n
}

function normalizeCgroupPath(path: string): string {
  return path === '/' ? '/' : path.endsWith('/') ? path.slice(0, -1) : path
}

/** Child-local cgroup readback. This is not controller/supervisor trust. */
export async function inspectChildLocalCgroupSanity(
  isolation: QualificationIsolationSpec,
  options: {
    selfPid: number
    paths?: IsolationPaths
  }
): Promise<{ kind: 'child_local_cgroup_sanity'; cgroupPath: string }> {
  const paths = options.paths ?? DEFAULT_PATHS
  const contents = await readText(join(paths.procRoot, String(options.selfPid), 'cgroup'), 'self_cgroup_unreadable')
  const unified = contents.split('\n').find((line) => line.startsWith('0::'))
  if (!unified) {
    throw new QualificationAdmissionError('cgroup_v2_required', 'cgroup_v2_required')
  }
  const selfCgroup = cgroupPathFromProcLine(unified)
  const expected = normalizeCgroupPath(isolation.cgroupPath)
  const actual = normalizeCgroupPath(selfCgroup)
  if (actual !== expected) {
    throw new QualificationAdmissionError('cgroup_membership_mismatch', 'cgroup_membership_mismatch')
  }
  const sliceDir = join(paths.cgroupFsRoot, isolation.cgroupPath.replace(/^\//, ''))
  const controllers = (await readText(join(sliceDir, 'cgroup.controllers'), 'cgroup_controllers_unreadable'))
    .trim()
    .split(/\s+/)
  for (const required of ['cpu', 'memory', 'pids']) {
    if (!controllers.includes(required)) {
      throw new QualificationAdmissionError(
        `cgroup_controller_missing_${required}`,
        `cgroup_controller_missing_${required}`
      )
    }
  }
  const cpu = parseCpuMax(await readText(join(sliceDir, 'cpu.max'), 'cpu_max_unreadable'))
  if (cpu > QUALIFICATION_CPU_MAX + 1e-9 || cpu > isolation.cpuMax + 1e-9) {
    throw new QualificationAdmissionError('cpu_limit_exceeds_budget', 'cpu_limit_exceeds_budget')
  }
  const memory = parseCgroupLimit(
    await readText(join(sliceDir, 'memory.max'), 'memory_max_unreadable'),
    'memory_unlimited',
    'memory_max_unreadable'
  )
  if (memory > QUALIFICATION_MEMORY_MAX_BYTES || memory > isolation.memoryMaxBytes) {
    throw new QualificationAdmissionError('memory_limit_exceeds_budget', 'memory_limit_exceeds_budget')
  }
  const pids = parseCgroupLimit(
    await readText(join(sliceDir, 'pids.max'), 'pids_max_unreadable'),
    'pids_unlimited',
    'pids_max_unreadable'
  )
  if (pids > isolation.pidsMax) {
    throw new QualificationAdmissionError('pids_limit_exceeds_budget', 'pids_limit_exceeds_budget')
  }
  return { kind: 'child_local_cgroup_sanity', cgroupPath: actual }
}

export function refuseNonLinuxPlatform(platform: NodeJS.Platform): void {
  if (platform !== 'linux') {
    throw new QualificationAdmissionError('linux_only', `unsupported_platform:${platform}`)
  }
}

export function refuseInheritedProductionIdentity(env: NodeJS.ProcessEnv): void {
  const blocked = [
    'ORCA_TERMINAL_HANDLE',
    'ORCA_USER_DATA_PATH',
    'ORCA_AGENT_SESSION_SPAWN_TOKEN',
    'ORCA_AGENT_SESSION_TOOL_TOKEN',
    'ORCA_BOT_TOOLS_TOKEN',
    'MCP_TOKEN',
    'ORCA_QUAL_ADMIT',
    'ORCA_QUAL_VERIFIED'
  ]
  if (blocked.some((key) => typeof env[key] === 'string' && env[key] !== '')) {
    throw new QualificationAdmissionError('inherited_production_identity', 'inherited_production_identity')
  }
}
