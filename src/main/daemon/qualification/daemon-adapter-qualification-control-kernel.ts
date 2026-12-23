import { lstat } from 'node:fs/promises'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import type { ControlPlan } from './daemon-adapter-qualification-control-plan'
import type { ControlBudget } from './daemon-adapter-qualification-control-budget'
import { controlNames, controlText, isControlMissing } from './daemon-adapter-qualification-control-io'
import { controlProcess, scanControlUid } from './daemon-adapter-qualification-control-proc'

export type KernelIdentity = { pid: number; startTicks: string; exe: string; controlGroup: string; cgroupInode: string; uid: number }

function refused(): never {
  throw new QualificationAdmissionError('control_cgroup', 'control_cgroup')
}

function groupPath(plan: ControlPlan, group: string): string {
  if (group !== `/system.slice/orca-qual-156-${plan.runId}.service`) {
    refused()
  }
  return `/sys/fs/cgroup${group}`
}

export function parseControlLimit(raw: string, max: bigint, zero = false): bigint {
  const text = raw.trim()
  if (!/^[0-9]{1,20}$/.test(text)) {
    refused()
  }
  const value = BigInt(text)
  if (value > max || (zero ? value !== 0n : value <= 0n)) {
    refused()
  }
  return value
}

async function inode(path: string, budget: ControlBudget): Promise<string> {
  const stat = await budget.within(lstat(path, { bigint: true }))
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    refused()
  }
  return stat.ino.toString()
}

async function subtree(path: string, budget: ControlBudget, empty: boolean): Promise<number[]> {
  const pending = [path]
  const pids = new Set<number>()
  let visited = 0
  while (pending.length) {
    if (++visited > 128) {
      refused()
    }
    const current = pending.pop()!
    await inode(current, budget)
    const events = await controlText(`${current}/cgroup.events`, 4096, budget)
    if (empty && !/^populated 0$/m.test(events)) {
      refused()
    }
    const raw = await controlText(`${current}/cgroup.procs`, 8192, budget)
    for (const line of raw.trim().split('\n').filter(Boolean)) {
      if (!/^[1-9][0-9]{0,9}$/.test(line)) {
        refused()
      }
      pids.add(Number(line))
      if (pids.size > 64 || empty) {
        refused()
      }
    }
    for (const name of await controlNames(current, 256, budget)) {
      if (!/^[A-Za-z0-9_.:-]{1,255}$/.test(name) || name === '.' || name === '..') {
        refused()
      }
      const child = `${current}/${name}`
      const stat = await budget.within(lstat(child))
      if (stat.isSymbolicLink()) {
        refused()
      }
      if (stat.isDirectory()) {
        pending.push(child)
      }
    }
  }
  return [...pids]
}

export async function captureControlKernel(
  plan: ControlPlan, pid: number, controlGroup: string, budget: ControlBudget
): Promise<KernelIdentity> {
  const path = groupPath(plan, controlGroup)
  const cgroupInode = await inode(path, budget)
  const process = await controlProcess(plan, pid, controlGroup, budget)
  const cpu = (await controlText(`${path}/cpu.max`, 128, budget)).trim().split(/\s+/)
  if (cpu.length !== 2) {
    refused()
  }
  const quota = parseControlLimit(cpu[0]!, 1_000_000n)
  const period = parseControlLimit(cpu[1]!, 1_000_000n)
  if (quota > period) {
    refused()
  }
  parseControlLimit(await controlText(`${path}/memory.max`, 128, budget), 1_073_741_824n)
  parseControlLimit(await controlText(`${path}/memory.swap.max`, 128, budget), 0n, true)
  parseControlLimit(await controlText(`${path}/pids.max`, 128, budget), 64n)
  const pids = await subtree(path, budget, false)
  if (!pids.includes(pid)) {
    refused()
  }
  for (const member of pids) {
    const observed = await controlProcess(plan, member, controlGroup, budget)
    if (observed.uid !== process.uid) {
      refused()
    }
  }
  if (await inode(path, budget) !== cgroupInode) {
    refused()
  }
  return { ...process, cgroupInode }
}

export async function confirmControlKernel(plan: ControlPlan, identity: KernelIdentity, budget: ControlBudget): Promise<void> {
  try {
    const observed = await captureControlKernel(plan, identity.pid, identity.controlGroup, budget)
    if (JSON.stringify(observed) !== JSON.stringify(identity)) {
      refused()
    }
  } catch (error) {
    if (!isControlMissing(error)) {
      throw error
    }
    try {
      await budget.within(lstat(`/proc/${identity.pid}`))
    } catch (missing) {
      if (isControlMissing(missing)) {
        return
      }
      throw missing
    }
    refused()
  }
}

export async function assertControlUidIdle(uid: number, budget: ControlBudget): Promise<void> {
  await scanControlUid(uid, budget)
}

export async function observeControlCleanup(plan: ControlPlan, identity: KernelIdentity, budget: ControlBudget): Promise<{
  empty: true; cgroupPresent: boolean; cgroupInode: string
}> {
  const path = groupPath(plan, identity.controlGroup)
  let cgroupPresent = true
  try {
    if (await inode(path, budget) !== identity.cgroupInode) {
      refused()
    }
    await subtree(path, budget, true)
  } catch (error) {
    if (!isControlMissing(error)) {
      throw error
    }
    // Only absence of the retained root permits the process-table corroboration path.
    try {
      await budget.within(lstat(path))
    } catch (missing) {
      if (!isControlMissing(missing)) {
        throw missing
      }
      cgroupPresent = false
    }
    if (cgroupPresent) {
      refused()
    }
  }
  await scanControlUid(plan.workload.uid, budget, identity.controlGroup)
  if (cgroupPresent) {
    if (await inode(path, budget) !== identity.cgroupInode) {
      refused()
    }
    await subtree(path, budget, true)
  }
  return { empty: true, cgroupPresent, cgroupInode: identity.cgroupInode }
}
