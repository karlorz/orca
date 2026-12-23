import { DbusError } from '../../linux-secret-service/dbus-connection'
import { buildControlBootstrap } from './daemon-adapter-qualification-control-bootstrap'
import { controlProperties } from './daemon-adapter-qualification-control-policy'
import { controlUnitName, type ControlPlan } from './daemon-adapter-qualification-control-plan'
import {
  SYSTEMD_MANAGER_PATH, SYSTEMD_UNIT_IFACE, SYSTEMD_SERVICE_IFACE, type ManagerCall
} from './daemon-adapter-qualification-system-bus'

export type ControlScenario = 'normal' | 'lost-start' | 'replacement' | 'policy' | 'collision' |
  'unref' | 'cleanup' | 'finalize' | 'boot' | 'deadline'

export type ControlFixtureState = {
  scenario: ControlScenario
  trace: string[]
  started: boolean
  terminal: boolean
  replaced: boolean
  cancelled: boolean
  observed: boolean
  now: number
  starts: number
  stops: number
}

export function fixtureManager(plan: ControlPlan, state: ControlFixtureState): ManagerCall {
  const unit = controlUnitName(plan)
  const unitPath = '/org/freedesktop/systemd1/unit/orca_2dqual_2d156'
  const invocationPath = '/org/freedesktop/systemd1/unit/_0123456789abcdef0123456789abcdef'
  const policy = Object.fromEntries(controlProperties(plan, buildControlBootstrap(plan))
    .map(([key, value]) => [key, value[1]]))
  const property = (iface: unknown, name: unknown): unknown => {
    if (iface === SYSTEMD_UNIT_IFACE) {
      const values: Record<string, unknown> = {
        Id: unit, Transient: true, Description: `Orca inert control ${plan.runId}`,
        InvocationID: Buffer.from(state.replaced ? 'f'.repeat(32) : plan.runId, 'hex'),
        ControlGroup: state.terminal ? '' : `/system.slice/${unit}`,
        ActiveState: state.terminal ? 'inactive' : 'active',
        SubState: state.terminal ? 'dead' : 'running', Job: [0, '/'],
        Requires: [], Wants: [], After: ['system.slice'],
        ActiveEnterTimestampMonotonic: 100n, InactiveEnterTimestampMonotonic: state.terminal ? 200n : 0n
      }
      if (typeof name === 'string' && Object.hasOwn(values, name)) {
        return values[name]
      }
    }
    if (iface === SYSTEMD_SERVICE_IFACE) {
      const values: Record<string, unknown> = {
        ...policy, MainPID: state.terminal ? 0 : 123, Result: 'success',
        ExecMainCode: state.terminal ? 1 : 0, ExecMainStatus: 0, CPUUsageNSec: 100n, MemoryPeak: 1024n
      }
      if (state.scenario === 'policy' && name === 'MemoryMax') {
        return 1n
      }
      if (typeof name === 'string' && Object.hasOwn(values, name)) {
        return values[name]
      }
    }
    throw new Error('unexpected_fixture_property')
  }
  return async (request) => {
    if (request.member === 'Get') {
      const [iface, name] = request.body ?? []
      if (request.path === SYSTEMD_MANAGER_PATH && name === 'Environment') {
        return [[]]
      }
      if (request.path !== unitPath && request.path !== invocationPath) {
        throw new Error('unexpected_fixture_path')
      }
      return [property(iface, name)]
    }
    state.trace.push(request.member)
    if (request.member === 'GetUnit') {
      if (state.scenario !== 'collision' && !state.started) {
        throw new DbusError('org.freedesktop.systemd1.NoSuchUnit', 'redacted')
      }
      return [unitPath]
    }
    if (request.member === 'StartTransientUnit') {
      state.starts++
      state.started = true
      if (state.scenario === 'lost-start') {
        throw new DbusError('org.freedesktop.DBus.Error.NoReply', 'redacted')
      }
      return ['/org/freedesktop/systemd1/job/10']
    }
    if (request.member === 'GetUnitByInvocationID') {
      return [invocationPath]
    }
    if (request.member === 'GetUnitByPID') {
      return [unitPath]
    }
    if (request.member === 'StopUnit') {
      state.stops++
      state.terminal = true
      return ['/org/freedesktop/systemd1/job/11']
    }
    if (request.member === 'UnrefUnit' && state.scenario === 'unref') {
      throw new DbusError('org.freedesktop.DBus.Error.Disconnected', 'redacted')
    }
    if (request.member === 'RefUnit' || request.member === 'UnrefUnit') {
      return []
    }
    throw new Error('unexpected_fixture_call')
  }
}
