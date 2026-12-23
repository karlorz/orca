import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DbusError } from '../../linux-secret-service/dbus-connection'
import type { ControlBudget } from './daemon-adapter-qualification-control-budget'
import { parseControlPlan } from './daemon-adapter-qualification-control-plan'
import { controlProperties } from './daemon-adapter-qualification-control-policy'
import { buildControlBootstrap } from './daemon-adapter-qualification-control-bootstrap'
import type { ManagerCall } from './daemon-adapter-qualification-system-bus'

const runId = '0123456789abcdef0123456789abcdef'
const unit = `orca-qual-156-${runId}.service`
const path = '/org/freedesktop/systemd1/unit/orca_2dqual_2d156'
const invocationPath = '/org/freedesktop/systemd1/unit/_0123456789abcdef0123456789abcdef'
export type ControlScenario = {
  replace?: boolean
  hang?: boolean
  collision?: boolean
  lostStart?: boolean
  refFailure?: boolean
  policy?: boolean
}

export async function controlFixtures(scenario: ControlScenario = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'chief156-control-fixture-'))
  const files = ['node', 'daemon-adapter-qualification-controller-entry.js', 'daemon-adapter-qualification-inert-entry.js']
  for (const name of files) {
    await writeFile(join(directory, name), 'inert-fixture')
  }
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  const entries = files.map((name) => ({ name, sha256: digest('inert-fixture') }))
  const artifactSetSha256 = digest(entries.map((file) => `${file.sha256}  ${file.name}\n`).join(''))
  const root = join(directory, 'protected')
  await mkdir(join(root, 'opt', 'orca-qualification-156'), { recursive: true })
  await mkdir(join(root, 'var', 'lib', 'orca-qualification-156', 'evidence'), { recursive: true })
  await mkdir(join(root, 'etc'))
  await mkdir(join(root, 'proc'))
  await writeFile(join(root, 'etc', 'passwd'), 'root:x:0:0:root:/root:/bin/sh\norca-q156-01234567:x:12000:12000:inert:/nonexistent:/usr/sbin/nologin\n')
  await writeFile(join(root, 'etc', 'group'), 'root:x:0:\norca-q156-01234567:x:12000:\n')
  await writeFile(join(root, 'proc', 'boot_id'), '11111111-2222-3333-4444-555555555555\n')
  const plan = parseControlPlan({
    schema: 'orca.daemon-adapter-qualification.control-plan/v1', mode: 'inert-normal-exit',
    runId, sourceCommit: '1'.repeat(40), createdAtUnixMs: 1000, expiresAtUnixMs: 91000,
    workload: { user: 'orca-q156-01234567', uid: 12000, gid: 12000 },
    artifacts: { directory: join(root, 'opt', 'orca-qualification-156', artifactSetSha256),
      artifactSetSha256, files: entries },
    evidenceDirectory: join(root, 'var', 'lib', 'orca-qualification-156', 'evidence', runId)
  })
  for (const file of entries) {
    await writeFile(join(plan.artifacts.directory, file.name), 'inert-fixture')
  }
  const calls: string[] = []
  let started = false
  let terminal = false
  let stopped = false
  const invocation = () => scenario.replace && stopped ? 'f'.repeat(32) : '0123456789abcdef0123456789abcdef'
  const unitValues: Record<string, unknown> = {
    Id: unit, Transient: true, Description: `Orca inert control ${plan.runId}`, InvocationID: Buffer.from(invocation(), 'hex'),
    ControlGroup: `/system.slice/${unit}`, Requires: [], Wants: [], After: ['system.slice'],
    ActiveEnterTimestampMonotonic: 100n, InactiveEnterTimestampMonotonic: 0n
  }
  const policy = Object.fromEntries(controlProperties(plan, buildControlBootstrap(plan)).map(([key, value]) => [key, value[1]]))
  const call: ManagerCall = async (request) => {
    calls.push(`${request.interface}:${request.member}`)
    if (request.member === 'Get') {
      const [, iface, property] = request.body!
      if (request.path === '/org/freedesktop/systemd1') {
        return [[]]
      }
      if (request.path === invocationPath) {
        if (property === 'InvocationID') {
          return [Buffer.from(invocation(), 'hex')]
        }
        return [property === 'Id' ? unit : `/system.slice/${unit}`]
      }
      if (property === 'ActiveState') {
        return [terminal ? 'inactive' : 'active']
      }
      if (property === 'SubState') {
        return [terminal ? 'dead' : 'running']
      }
      if (property === 'Job') {
        return [[0, '/']]
      }
      if (property === 'ControlGroup') {
        return [terminal ? '' : `/system.slice/${unit}`]
      }
      if (iface === 'org.freedesktop.systemd1.Unit') {
        return [property === 'InactiveEnterTimestampMonotonic' && terminal ? 200n : unitValues[property as string]]
      }
      if (property === 'MainPID') {
        return [terminal ? 0 : process.pid]
      }
      if (property === 'Result') {
        return ['success']
      }
      if (property === 'ExecMainCode') {
        return [terminal ? 1 : 0]
      }
      if (property === 'ExecMainStatus') {
        return [0]
      }
      if (property === 'CPUUsageNSec') {
        return [100n]
      }
      if (property === 'MemoryPeak') {
        return [1024n]
      }
      if (scenario.policy && property === 'MemoryMax') {
        return [1n]
      }
      return [policy[property as string]]
    }
    if (request.member === 'GetUnit') {
      if (!started || scenario.collision) {
        throw new DbusError('bus_call_failed', 'redacted', undefined, 'org.freedesktop.systemd1.NoSuchUnit')
      }
      return [path]
    }
    if (request.member === 'StartTransientUnit') {
      if (!scenario.lostStart) {
        started = true
      }
      return ['/org/freedesktop/systemd1/job/10']
    }
    if (request.member === 'GetUnitByInvocationID') {
      return [invocationPath]
    }
    if (request.member === 'GetUnitByPID') {
      return [path]
    }
    if (request.member === 'StopUnit') {
      stopped = true
      if (!scenario.hang) {
        terminal = true
      }
      return ['/org/freedesktop/systemd1/job/11']
    }
    if (request.member === 'UnrefUnit') {
      if (scenario.refFailure) {
        throw new DbusError('bus_closed', 'redacted')
      }
      return []
    }
    if (request.member === 'RefUnit') {
      return []
    }
    throw new Error('unexpected-fixture-call')
  }
  const budget = { check: () => 90_000 } as ControlBudget
  const original = Date.now
  Date.now = () => 1000
  return { plan, root, directory, call, calls, budget,
    async cleanup() {
      Date.now = original
      await rm(directory, { recursive: true, force: true })
    } }
}
