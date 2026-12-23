import { describe, expect, it } from 'vitest'
import { DbusError } from '../../linux-secret-service/dbus-connection'
import {
  invocationIdFromBytes,
  rejectInfinity,
  requireEmptyExecArray,
  SYSTEMD_INFINITY,
  usecToSeconds
} from './daemon-adapter-qualification-manager-decode'
import { readLiveManagerUnit } from './daemon-adapter-qualification-manager-read'
import { observeLiveManager } from './daemon-adapter-qualification-live'
import {
  openSystemManagerBus,
  systemdManagerCall,
  systemdPropertyGet,
  systemBusUnavailableReason
} from './daemon-adapter-qualification-system-bus'
import { controllerAdmissionAdmitsRuntime, controllerRuntimeCapability } from './daemon-adapter-qualification-controller'
import { unsupportedPrivateLifecycle } from './daemon-adapter-qualification-private-lifecycle'
import { encodeDbusMessage } from '../../linux-secret-service/dbus-wire'
import { decodeDbusMessage } from '../../linux-secret-service/dbus-wire-reader'
import { DBUS_NO_AUTO_START } from '../../linux-secret-service/dbus-wire-types'

const INVOCATION = Buffer.from('0123456789abcdef0123456789abcdef', 'hex')

function properties(map: Record<string, unknown>) {
  return async (call: { member: string; body?: unknown[] }) => {
    if (call.member === 'GetUnitByPID') {
      expect(call.body?.[0]).toBe(42)
      return ['/org/freedesktop/systemd1/unit/orca_2dqual_2eervice']
    }
    if (call.member === 'GetUnitByInvocationID') {
      return ['/org/freedesktop/systemd1/unit/_0123456789abcdef0123456789abcdef']
    }
    if (call.member === 'Get') {
      const property = String(call.body?.[1])
      if (!(property in map)) {
        throw new DbusError('org.freedesktop.DBus.Error.UnknownProperty', property)
      }
      return [map[property]]
    }
    throw new Error(`unexpected ${call.member}`)
  }
}

const validProps = {
  Id: 'orca-qual.service',
  Type: 'exec',
  Restart: 'no',
  RuntimeMaxUSec: 600_000_000n,
  RuntimeRandomizedExtraUSec: 0n,
  TimeoutStopUSec: 10_000_000n,
  ExecStop: [],
  ExecStopPost: [],
  KillMode: 'control-group',
  SendSIGKILL: true,
  ControlGroup: '/orca-qual-run1.slice',
  InvocationID: INVOCATION,
  ActiveEnterTimestampMonotonic: 1_000_000n,
  CPUQuotaPerSecUSec: 1_000_000n,
  MemoryMax: 1_073_741_824n,
  MemorySwapMax: 0n,
  TasksMax: 32n
}

describe('qualification systemd manager decode', () => {
  it('converts uint64 usec with infinity and unsafe bounds rejected', () => {
    expect(usecToSeconds(600_000_000n, 'runtime_max')).toBe(600)
    expect(() => rejectInfinity(SYSTEMD_INFINITY, 'runtime_max')).toThrowError(/unlimited/)
    expect(() => usecToSeconds(2n ** 62n, 'runtime_max')).toThrowError(/unsafe_uint64/)
    expect(invocationIdFromBytes(INVOCATION)).toBe('0123456789abcdef0123456789abcdef')
    expect(() => invocationIdFromBytes(Buffer.alloc(15))).toThrowError(/length_15/)
    expect(requireEmptyExecArray([], 'exec_stop')).toBe(null)
    expect(() => requireEmptyExecArray([['/bin/true']], 'exec_stop')).toThrowError(/not_empty/)
    expect(() => requireEmptyExecArray('x', 'exec_stop')).toThrowError(/not_array/)
  })

  it('ceils positive partial usec seconds and rejects unsafe raw bounds', () => {
    expect(usecToSeconds(0n, 'runtime_max')).toBe(0)
    expect(usecToSeconds(1n, 'runtime_max')).toBe(1)
    expect(usecToSeconds(999n, 'runtime_max')).toBe(1)
    expect(usecToSeconds(1_000n, 'runtime_max')).toBe(1)
    expect(usecToSeconds(1_000_000n, 'runtime_max')).toBe(1)
    expect(usecToSeconds(1_000_001n, 'runtime_max')).toBe(2)
    const maxSafeUsec = BigInt(Number.MAX_SAFE_INTEGER)
    expect(usecToSeconds(maxSafeUsec, 'runtime_max')).toBe(9_007_199_255)
    expect(() => usecToSeconds(maxSafeUsec + 1n, 'runtime_max')).toThrowError(/unsafe_uint64/)
    expect(() => usecToSeconds(-1n, 'runtime_max')).toThrowError(/unsafe_uint64/)
    expect(() => usecToSeconds(SYSTEMD_INFINITY, 'runtime_max')).toThrowError(/unlimited/)
  })

  it('reads live unit properties through an injected D-Bus call seam', async () => {
    const unit = await readLiveManagerUnit(properties(validProps), 42)
    expect(unit.type).toBe('exec')
    expect(unit.invocationId).toBe('0123456789abcdef0123456789abcdef')
    expect(unit.cpuQuotaPercent).toBe(100)
    expect(unit.execStop).toBe(null)
    expect(unit.execStopPost).toBe(null)
    expect(controllerRuntimeCapability().admitsRuntime).toBe(false)
    expect(controllerAdmissionAdmitsRuntime()).toBe(false)
  })

  it('rejects an invocation-addressed object resolving to different identity properties', async () => {
    const base = properties(validProps)
    await expect(readLiveManagerUnit(async (request) => {
      if (request.member === 'Get' && request.path.endsWith('/_0123456789abcdef0123456789abcdef') &&
          request.body?.[1] === 'InvocationID') {
        return [Buffer.from('f'.repeat(32), 'hex')]
      }
      return base(request)
    }, 42)).rejects.toMatchObject({ code: 'invocation_mismatch' })
  })

  it('fails closed on missing properties and unsupported GetUnitByInvocationID', async () => {
    const missing = { ...validProps }
    delete (missing as { KillMode?: string }).KillMode
    await expect(readLiveManagerUnit(properties(missing), 42)).rejects.toMatchObject({
      code: 'property_missing',
      message: 'property_missing:org.freedesktop.systemd1.Service.KillMode'
    })
    const call = properties(validProps)
    await expect(
      readLiveManagerUnit(async (request) => {
        if (request.member === 'GetUnitByInvocationID') {
          throw new DbusError('org.freedesktop.DBus.Error.UnknownMethod', 'GetUnitByInvocationID')
        }
        return call(request)
      }, 42)
    ).rejects.toMatchObject({
      code: 'GetUnitByInvocationID_unsupported',
      message: 'GetUnitByInvocationID_unsupported'
    })
  })

  it('reports distinct manager stages without leaking injected error text', async () => {
    const secret = 'password=leaked'
    const errorName = 'org.freedesktop.DBus.Error.token=supersecret'
    const base = properties(validProps)
    const initialError = await readLiveManagerUnit(async () => {
      throw new DbusError(errorName, secret)
    }, 42).catch((error: unknown) => error)
    expect(initialError).toMatchObject({
      code: 'GetUnitByPID_failed',
      message: 'GetUnitByPID_failed'
    })
    const propertyError = await readLiveManagerUnit(async (request) => {
      if (request.member === 'Get') {
        throw new DbusError(errorName, secret)
      }
      return base(request)
    }, 42).catch((error: unknown) => error)
    expect(propertyError).toMatchObject({
      code: 'property_missing',
      message: 'property_missing:org.freedesktop.systemd1.Service.Type'
    })
    const invocationError = await readLiveManagerUnit(async (request) => {
      if (request.member === 'GetUnitByInvocationID') {
        throw new DbusError(errorName, secret)
      }
      return base(request)
    }, 42).catch((error: unknown) => error)
    expect(invocationError).toMatchObject({
      code: 'GetUnitByInvocationID_failed',
      message: 'GetUnitByInvocationID_failed'
    })
    const initialObservation = await observeLiveManager({
      uid: 0,
      pid: 42,
      call: async () => {
        throw new DbusError(errorName, secret)
      },
      readBootId: async () => '11111111-2222-3333-4444-555555555555'
    })
    expect(initialObservation).toEqual({ status: 'unsupported', reason: 'GetUnitByPID_failed' })
    const propertyObservation = await observeLiveManager({
      uid: 0,
      pid: 42,
      call: async (request) => {
        if (request.member === 'Get') {
          throw new DbusError(errorName, secret)
        }
        return base(request)
      },
      readBootId: async () => '11111111-2222-3333-4444-555555555555'
    })
    expect(propertyObservation).toEqual({ status: 'unsupported', reason: 'property_missing' })
    const renderedErrors = [initialError, propertyError, invocationError]
      .map((error) => `${String(error)}:${JSON.stringify(error)}`)
      .join('\n')
    const renderedObservations = JSON.stringify({ initialObservation, propertyObservation })
    expect(renderedErrors).not.toContain(secret)
    expect(renderedErrors).not.toContain(errorName)
    expect(renderedObservations).not.toContain(secret)
    expect(renderedObservations).not.toContain(errorName)
  })

  it('returns manager_read_failed for generic observation errors', async () => {
    const observation = await observeLiveManager({
      uid: 0,
      pid: 42,
      call: properties(validProps),
      readBootId: async () => {
        throw new Error('token=supersecret')
      }
    })
    expect(observation).toEqual({ status: 'unsupported', reason: 'manager_read_failed' })
    expect(JSON.stringify(observation)).not.toContain('supersecret')
  })

  it('does not complete from live observation without cloud01 proof and refuses private daemon start', async () => {
    const live = await observeLiveManager({
      uid: 0,
      pid: 42,
      call: properties(validProps),
      readBootId: async () => '11111111-2222-3333-4444-555555555555'
    })
    expect(live.status).toBe('observed')
    expect(controllerRuntimeCapability().admitsRuntime).toBe(false)
    expect(() => unsupportedPrivateLifecycle()).toThrowError(/private_lifecycle_unsupported/)
  })

  it('round-trips GetUnitByPID and Properties.Get on the real D-Bus codec with noAutoStart', () => {
    const pidCall = systemdManagerCall('GetUnitByPID', 'u', [42])
    const request = encodeDbusMessage({
      type: 1,
      flags: pidCall.noAutoStart ? DBUS_NO_AUTO_START : 0,
      serial: 3,
      destination: pidCall.destination,
      path: pidCall.path,
      interface: pidCall.interface,
      member: pidCall.member,
      signature: pidCall.signature ?? '',
      body: pidCall.body ?? []
    })
    expect(request[2] & DBUS_NO_AUTO_START).toBe(DBUS_NO_AUTO_START)
    expect(decodeDbusMessage(request)).toMatchObject({
      member: 'GetUnitByPID',
      signature: 'u',
      body: [42]
    })
    const get = systemdPropertyGet('/org/freedesktop/systemd1/unit/x', 'org.freedesktop.systemd1.Service', 'Type')
    const getFrame = encodeDbusMessage({
      type: 1,
      flags: DBUS_NO_AUTO_START,
      serial: 4,
      destination: get.destination,
      path: get.path,
      interface: get.interface,
      member: get.member,
      signature: get.signature ?? '',
      body: get.body ?? []
    })
    expect(decodeDbusMessage(getFrame).body).toEqual([
      'org.freedesktop.systemd1.Service',
      'Type'
    ])
    const reply = encodeDbusMessage({
      type: 2,
      flags: 0,
      serial: 9,
      replySerial: 4,
      destination: ':1.0',
      signature: 'v',
      body: [['s', 'exec']]
    })
    expect(decodeDbusMessage(reply).body).toEqual(['exec'])
  })

  it('does not leak secret-like transport exceptions and closes after a failed manager call', async () => {
    const reason = systemBusUnavailableReason(new Error('token=supersecret'))
    expect(reason).toBe('system_bus_unavailable')
    expect(reason).not.toContain('secret')
    let closed = false
    const bus = await openSystemManagerBus({
      uid: 0,
      timeoutMs: 20,
      connect: async () => ({
        call: async () => {
          throw new Error('password=leaked')
        },
        close: () => {
          closed = true
        }
      })
    })
    let failure: unknown
    try {
      failure = await readLiveManagerUnit(bus.call, 42).catch((error: unknown) => error)
    } finally {
      bus.close()
    }
    expect(failure).toMatchObject({
      code: 'GetUnitByPID_failed',
      message: 'GetUnitByPID_failed'
    })
    expect(`${String(failure)}:${JSON.stringify(failure)}`).not.toContain('password=leaked')
    expect(closed).toBe(true)
    expect(JSON.stringify({ reason })).not.toContain('supersecret')
  })
})
