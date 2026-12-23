import { parseLinuxStartTicks } from '../../orcad/instance-lock/parse-linux-start-ticks'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import type { ControlBudget } from './daemon-adapter-qualification-control-budget'
import type { ControlPlan } from './daemon-adapter-qualification-control-plan'
import { controlProbeArgv } from './daemon-adapter-qualification-control-plan'
import { controlLink, controlNames, controlRead, controlText, isControlMissing } from './daemon-adapter-qualification-control-io'

export function processRefused(): never {
  throw new QualificationAdmissionError('control_process', 'control_process')
}

export function parseControlIds(status: string, field: 'Uid' | 'Gid'): number[] {
  const match = new RegExp(`^${field}:[ \\t]+(\\d+)[ \\t]+(\\d+)[ \\t]+(\\d+)[ \\t]+(\\d+)$`, 'm').exec(status)
  if (!match) {
    processRefused()
  }
  const ids = match.slice(1).map(Number)
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 0)) {
    processRefused()
  }
  return ids
}

export async function controlProcess(plan: ControlPlan, pid: number, group: string, budget: ControlBudget) {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    processRefused()
  }
  const root = `/proc/${pid}`
  const before = parseLinuxStartTicks(await controlText(`${root}/stat`, 4096, budget))
  if (!before || !/^[0-9]{1,20}$/.test(before)) {
    processRefused()
  }
  const status = await controlText(`${root}/status`, 16384, budget)
  if (parseControlIds(status, 'Uid').some((id) => id !== plan.workload.uid) ||
      parseControlIds(status, 'Gid').some((id) => id !== plan.workload.gid)) {
    processRefused()
  }
  const groupMatch = /^Groups:[ \t]*(.*)$/m.exec(status)
  if (!groupMatch) {
    processRefused()
  }
  const groups = groupMatch[1]!.trim().split(/[ \t]+/).filter(Boolean)
  if (groups.some((id) => id !== String(plan.workload.gid))) {
    processRefused()
  }
  const exe = await controlLink(`${root}/exe`, budget)
  if (exe !== `${plan.artifacts.directory}/node`) {
    processRefused()
  }
  const cmdline = await controlRead(`${root}/cmdline`, 4096, budget)
  if (!cmdline.equals(Buffer.from(`${controlProbeArgv(plan).join('\0')}\0`))) {
    processRefused()
  }
  const cgroup = await controlText(`${root}/cgroup`, 4096, budget)
  if (cgroup.trim() !== `0::${group}`) {
    processRefused()
  }
  const selfGroup = await controlText('/proc/self/cgroup', 4096, budget)
  if (selfGroup.split('\n').some((line) => line === `0::${group}` || line.startsWith(`0::${group}/`))) {
    processRefused()
  }
  const env = await controlRead(`${root}/environ`, 16384, budget)
  for (const assignment of env.toString('utf8').split('\0').filter(Boolean)) {
    if (assignment.length > 4096) {
      processRefused()
    }
    const index = assignment.indexOf('=')
    const name = assignment.slice(0, index)
    const value = assignment.slice(index + 1)
    if (index <= 0 || !['PATH', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'HOME', 'SHELL', 'INVOCATION_ID', 'SYSTEMD_EXEC_PID', 'JOURNAL_STREAM', 'MEMORY_PRESSURE_WATCH', 'MEMORY_PRESSURE_WRITE'].includes(name) ||
        /[\r\n]/.test(value)) {
      processRefused()
    }
    if ((name === 'USER' || name === 'LOGNAME') && value !== plan.workload.user) {
      processRefused()
    }
    if (name === 'HOME' && value !== '/nonexistent') {
      processRefused()
    }
  }
  const after = parseLinuxStartTicks(await controlText(`${root}/stat`, 4096, budget))
  if (after !== before) {
    processRefused()
  }
  return { pid, startTicks: before, exe, controlGroup: group, uid: plan.workload.uid }
}

export async function scanControlUid(uid: number, budget: ControlBudget, group?: string): Promise<void> {
  for (const name of await controlNames('/proc', 32768, budget)) {
    if (!/^[1-9][0-9]*$/.test(name)) {
      continue
    }
    try {
      const status = await controlText(`/proc/${name}/status`, 16384, budget)
      if (parseControlIds(status, 'Uid').includes(uid)) {
        processRefused()
      }
      if (group) {
        const cgroup = await controlText(`/proc/${name}/cgroup`, 4096, budget)
        if (cgroup.split('\n').some((line) => line === `0::${group}` || line.startsWith(`0::${group}/`))) {
          processRefused()
        }
      }
    } catch (error) {
      if (!isControlMissing(error)) {
        throw error
      }
    }
  }
}
