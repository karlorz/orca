import { DbusError } from '../../linux-secret-service/dbus-connection'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { invocationIdFromBytes } from './daemon-adapter-qualification-manager-decode'
import { buildControlBootstrap } from './daemon-adapter-qualification-control-bootstrap'
import { controlProbeArgv, controlUnitName, type ControlPlan } from './daemon-adapter-qualification-control-plan'
import { ControlBudget, CONTROL_CLEANUP_RESERVE_MS } from './daemon-adapter-qualification-control-budget'
import {
  SYSTEMD_MANAGER_IFACE, SYSTEMD_MANAGER_PATH, SYSTEMD_SERVICE_IFACE, SYSTEMD_UNIT_IFACE,
  systemdManagerCall, systemdPropertyGet, type ManagerCall
} from './daemon-adapter-qualification-system-bus'
import { controlProperties, assertControlPolicy } from './daemon-adapter-qualification-control-policy'

type UnitSnapshot = {
  unitPath: string
  invocationId: string
  controlGroup: string
  pid: number
  activeState: string
  subState: string
  jobId: number
  result: string
  execMainCode: number
  execMainStatus: number
}

function fail(): never {
  throw new QualificationAdmissionError('control_manager_identity', 'control_manager_identity')
}

export function controlJobPath(reply: unknown[]): string {
  if (reply.length !== 1 || typeof reply[0] !== 'string' ||
      !/^\/org\/freedesktop\/systemd1\/job\/[1-9][0-9]*$/.test(reply[0])) fail()
  return reply[0]
}

function objectPath(reply: unknown[]): string {
  if (reply.length !== 1 || typeof reply[0] !== 'string' ||
      !/^\/org\/freedesktop\/systemd1\/unit\/[A-Za-z0-9_]+$/.test(reply[0])) fail()
  return reply[0]
}

export function controlStartRequest(plan: ControlPlan) {
  return systemdManagerCall('StartTransientUnit', 'ssa(sv)a(sa(sv))', [
    controlUnitName(plan), 'fail', controlProperties(plan, buildControlBootstrap(plan)), []
  ])
}

export class ControlManager {
  private reserveMs = CONTROL_CLEANUP_RESERVE_MS

  beginCleanup(): void {
    this.reserveMs = 0
  }

  constructor(
    private readonly plan: ControlPlan,
    private readonly rawCall: ManagerCall,
    private readonly budget: ControlBudget
  ) {}

  private call: ManagerCall = async (request) => {
    const timeoutMs = Math.min(2_000, this.budget.check(this.reserveMs))
    return this.budget.within(this.rawCall({ ...request, timeoutMs, noAutoStart: true }), this.reserveMs, timeoutMs)
  }

  async get(path: string, iface: string, property: string): Promise<unknown> {
    const reply = await this.call(systemdPropertyGet(path, iface, property))
    if (reply.length !== 1) fail()
    return reply[0]
  }

  async preflight(): Promise<void> {
    const env = await this.get(SYSTEMD_MANAGER_PATH, SYSTEMD_MANAGER_IFACE, 'Environment')
    if (!Array.isArray(env) || env.length !== 0) {
      throw new QualificationAdmissionError('control_manager_environment', 'control_manager_environment')
    }
    try {
      await this.call(systemdManagerCall('GetUnit', 's', [controlUnitName(this.plan)]))
    } catch (error) {
      if (error instanceof DbusError && error.errorName === 'org.freedesktop.systemd1.NoSuchUnit') return
      throw new QualificationAdmissionError('control_unit_collision', 'control_unit_collision')
    }
    throw new QualificationAdmissionError('control_unit_collision', 'control_unit_collision')
  }

  async start(): Promise<string> {
    return controlJobPath(await this.call(controlStartRequest(this.plan)))
  }

  async reference(): Promise<void> {
    const reply = await this.call(systemdManagerCall('RefUnit', 's', [controlUnitName(this.plan)]))
    if (reply.length !== 0) fail()
  }

  async unreference(): Promise<void> {
    const reply = await this.call(systemdManagerCall('UnrefUnit', 's', [controlUnitName(this.plan)]))
    if (reply.length !== 0) fail()
  }

  async isActive(): Promise<boolean> {
    const path = objectPath(await this.call(systemdManagerCall('GetUnit', 's', [controlUnitName(this.plan)])))
    const state = await this.get(path, SYSTEMD_UNIT_IFACE, 'ActiveState')
    if (state === 'activating') return false
    if (state !== 'active') {
      throw new QualificationAdmissionError('control_fast_exit', 'control_fast_exit')
    }
    return true
  }

  async snapshot(): Promise<UnitSnapshot> {
    const unitPath = objectPath(await this.call(systemdManagerCall('GetUnit', 's', [controlUnitName(this.plan)])))
    const unit = (name: string) => this.get(unitPath, SYSTEMD_UNIT_IFACE, name)
    const service = (name: string) => this.get(unitPath, SYSTEMD_SERVICE_IFACE, name)
    if (await unit('Id') !== controlUnitName(this.plan) || await unit('Transient') !== true ||
        await unit('Description') !== `Orca inert control ${this.plan.runId}`) fail()
    const invocationId = invocationIdFromBytes(await unit('InvocationID'))
    if (/^0+$/.test(invocationId)) fail()
    const controlGroup = await unit('ControlGroup')
    if (controlGroup !== `/system.slice/${controlUnitName(this.plan)}` && controlGroup !== '') fail()
    const invocationPath = objectPath(await this.call(systemdManagerCall(
      'GetUnitByInvocationID', 'ay', [Buffer.from(invocationId, 'hex')]
    )))
    if (await this.get(invocationPath, SYSTEMD_UNIT_IFACE, 'Id') !== controlUnitName(this.plan) ||
        invocationIdFromBytes(await this.get(invocationPath, SYSTEMD_UNIT_IFACE, 'InvocationID')) !== invocationId ||
        await this.get(invocationPath, SYSTEMD_UNIT_IFACE, 'ControlGroup') !== controlGroup) fail()
    const pid = await service('MainPID')
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 0) fail()
    if (pid > 0) {
      if (objectPath(await this.call(systemdManagerCall('GetUnitByPID', 'u', [pid]))) !== unitPath) fail()
    }
    const activeState = await unit('ActiveState')
    const subState = await unit('SubState')
    const job = await unit('Job')
    const result = await service('Result')
    const execMainCode = await service('ExecMainCode')
    const execMainStatus = await service('ExecMainStatus')
    if (!['active', 'activating', 'deactivating', 'inactive', 'failed'].includes(String(activeState)) ||
        !['running', 'start', 'start-post', 'stop', 'stop-sigterm', 'stop-sigkill', 'dead', 'failed'].includes(String(subState)) ||
        !Array.isArray(job) || job.length !== 2 || typeof job[0] !== 'number' || !Number.isSafeInteger(job[0]) || job[0] < 0 ||
        (job[0] === 0 ? job[1] !== '/' : job[1] !== `/org/freedesktop/systemd1/job/${job[0]}`) ||
        !['success', 'exit-code', 'signal', 'core-dump', 'timeout', 'resources', 'protocol', 'start-limit-hit', 'oom-kill', 'exec-condition', 'watchdog'].includes(String(result)) ||
        typeof execMainCode !== 'number' || !Number.isSafeInteger(execMainCode) || execMainCode < 0 || execMainCode > 3 ||
        typeof execMainStatus !== 'number' || !Number.isSafeInteger(execMainStatus) || execMainStatus < 0 || execMainStatus > 255) fail()
    return { unitPath, invocationId, controlGroup, pid, activeState: String(activeState),
      subState: String(subState), jobId: job[0], result: String(result), execMainCode, execMainStatus }
  }

  async assertPolicy(snapshot: UnitSnapshot): Promise<void> {
    await assertControlPolicy(this.plan, (iface, name) => this.get(snapshot.unitPath, iface, name))
    const exec = await this.get(snapshot.unitPath, SYSTEMD_SERVICE_IFACE, 'ExecStart')
    const argv = controlProbeArgv(this.plan)
    if (!Array.isArray(exec) || exec.length !== 1 || !Array.isArray(exec[0]) ||
        exec[0][0] !== argv[0] || JSON.stringify(exec[0][1]) !== JSON.stringify(argv) || exec[0][2] !== false) fail()
    const stdin = await this.get(snapshot.unitPath, SYSTEMD_SERVICE_IFACE, 'StandardInputData')
    if (!Buffer.isBuffer(stdin) || !stdin.equals(buildControlBootstrap(this.plan))) fail()
  }

  async dependencies(snapshot: UnitSnapshot): Promise<string[]> {
    const names = new Set<string>()
    for (const property of ['Requires', 'Wants', 'After']) {
      const value = await this.get(snapshot.unitPath, SYSTEMD_UNIT_IFACE, property)
      if (!Array.isArray(value) || value.length > 128) fail()
      for (const name of value) {
        if (typeof name !== 'string' || !/^[A-Za-z0-9_.@:-]{1,255}$/.test(name)) fail()
        names.add(name)
      }
    }
    if (names.size > 128) fail()
    return [...names].sort()
  }

  async accounting(snapshot: UnitSnapshot): Promise<{ cpuUsageNSec: string; memoryPeakBytes: string; activeEnterUSec: string; inactiveEnterUSec: string }> {
    const read = async (iface: string, name: string) => {
      const value = await this.get(snapshot.unitPath, iface, name)
      if (typeof value !== 'bigint' || value < 0n || value >= (1n << 64n) - 1n) fail()
      return value.toString()
    }
    const cpuUsageNSec = await read(SYSTEMD_SERVICE_IFACE, 'CPUUsageNSec')
    const memoryPeakBytes = await read(SYSTEMD_SERVICE_IFACE, 'MemoryPeak')
    const activeEnterUSec = await read(SYSTEMD_UNIT_IFACE, 'ActiveEnterTimestampMonotonic')
    const inactiveEnterUSec = await read(SYSTEMD_UNIT_IFACE, 'InactiveEnterTimestampMonotonic')
    if (BigInt(activeEnterUSec) === 0n || BigInt(inactiveEnterUSec) < BigInt(activeEnterUSec) ||
        BigInt(memoryPeakBytes) > 1_073_741_824n) fail()
    return { cpuUsageNSec, memoryPeakBytes, activeEnterUSec, inactiveEnterUSec }
  }

  async stop(): Promise<string> {
    return controlJobPath(await this.call(systemdManagerCall('StopUnit', 'ss', [controlUnitName(this.plan), 'fail'])))
  }
}

export type ControlUnitSnapshot = UnitSnapshot
