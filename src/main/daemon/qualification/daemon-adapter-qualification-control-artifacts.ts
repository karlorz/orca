import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { ControlBudget } from './daemon-adapter-qualification-control-budget'
import type { ControlPlan } from './daemon-adapter-qualification-control-plan'
import { controlIoError, controlNames, controlText, protectedControlPath } from './daemon-adapter-qualification-control-io'

async function artifactHash(path: string, budget: ControlBudget): Promise<string> {
  await protectedControlPath(path, false, budget)
  const file = await budget.within(open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  try {
    const stat = await budget.within(file.stat())
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) || stat.size <= 0 || stat.size > 128 * 1024 * 1024) {
      controlIoError()
    }
    if (path.endsWith('/node') && !(stat.mode & 0o111)) {
      controlIoError()
    }
    const hash = createHash('sha256')
    const bytes = Buffer.alloc(65536)
    let total = 0
    while (true) {
      budget.check()
      const { bytesRead } = await budget.within(file.read(bytes, 0, bytes.length, null))
      if (!bytesRead) {
        break
      }
      total += bytesRead
      if (total > stat.size) {
        controlIoError()
      }
      hash.update(bytes.subarray(0, bytesRead))
    }
    const after = await budget.within(file.stat())
    if (total !== stat.size || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      controlIoError()
    }
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

export async function preflightControlArtifacts(plan: ControlPlan, budget: ControlBudget): Promise<void> {
  await protectedControlPath(plan.artifacts.directory, true, budget)
  const canonical = plan.artifacts.files.map((file) => `${file.sha256}  ${file.name}\n`).join('')
  if (createHash('sha256').update(canonical).digest('hex') !== plan.artifacts.artifactSetSha256) {
    controlIoError()
  }
  const expected = new Set(plan.artifacts.files.map((file) => file.name))
  const actual = new Set<string>()
  for (const name of await controlNames(plan.artifacts.directory, 129, budget)) {
    if (name === 'chunks') {
      await protectedControlPath(`${plan.artifacts.directory}/chunks`, true, budget)
      for (const chunk of await controlNames(`${plan.artifacts.directory}/chunks`, 128, budget)) {
        actual.add(`chunks/${chunk}`)
      }
    } else {
      actual.add(name)
    }
  }
  if (actual.size !== expected.size || [...actual].some((name) => !expected.has(name))) {
    controlIoError()
  }
  let total = 0
  for (const file of plan.artifacts.files) {
    const path = `${plan.artifacts.directory}/${file.name}`
    const handle = await budget.within(open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
    try {
      total += (await budget.within(handle.stat())).size
    } finally {
      await handle.close()
    }
    if (total > 256 * 1024 * 1024) {
      controlIoError()
    }
    if (await artifactHash(path, budget) !== file.sha256) {
      controlIoError()
    }
  }
  if (process.execPath !== `${plan.artifacts.directory}/node` ||
      process.argv[1] !== `${plan.artifacts.directory}/daemon-adapter-qualification-controller-entry.js`) {
    controlIoError()
  }
}

export async function preflightControlAccount(plan: ControlPlan, budget: ControlBudget): Promise<void> {
  const passwd = (await controlText('/etc/passwd', 262144, budget)).split('\n').filter(Boolean).map((line) => line.split(':'))
  const accounts = passwd.filter((parts) => parts[0] === plan.workload.user || parts[2] === String(plan.workload.uid))
  if (accounts.length !== 1) {
    controlIoError()
  }
  const account = accounts[0]!
  if (account.length !== 7 || account[0] !== plan.workload.user || account[2] !== String(plan.workload.uid) ||
      account[3] !== String(plan.workload.gid) || account[5] !== '/nonexistent' ||
      !['/usr/sbin/nologin', '/sbin/nologin'].includes(account[6]!)) {
    controlIoError()
  }
  if (passwd.some((parts) => parts !== account && parts[3] === String(plan.workload.gid))) {
    controlIoError()
  }
  const groups = (await controlText('/etc/group', 262144, budget)).split('\n').filter(Boolean).map((line) => line.split(':'))
  const own = groups.filter((parts) => parts[0] === plan.workload.user || parts[2] === String(plan.workload.gid))
  if (own.length !== 1 || own[0]![0] !== plan.workload.user || own[0]![2] !== String(plan.workload.gid) || own[0]![3] !== '' ||
      groups.some((parts) => parts[3]?.split(',').includes(plan.workload.user))) {
    controlIoError()
  }
}
