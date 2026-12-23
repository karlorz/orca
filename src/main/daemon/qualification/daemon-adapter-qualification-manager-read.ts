import { DbusError } from '../../linux-secret-service/dbus-connection'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import {
  cpuQuotaPercentFromPerSecUsec,
  invocationIdFromBytes,
  memoryBytesFromUint64,
  rejectInfinity,
  requireBigInt,
  requireBooleanTrue,
  requireEmptyExecArray,
  requireExactString,
  usecToSeconds
} from './daemon-adapter-qualification-manager-decode'
import {
  SYSTEMD_SERVICE_IFACE,
  SYSTEMD_UNIT_IFACE,
  type ManagerCall,
  systemdManagerCall,
  systemdPropertyGet
} from './daemon-adapter-qualification-system-bus'

export type LiveManagerUnit = {
  unitPath: string
  type: 'exec'
  restart: 'no'
  runtimeMaxSec: number
  runtimeRandomizedExtraSec: 0
  timeoutStopSec: number
  execStop: null
  execStopPost: null
  killMode: 'control-group'
  sendSigkill: true
  controlGroup: string
  invocationId: string
  activeEnterTimestampMonotonicUsec: bigint
  cpuQuotaPercent: number
  memoryMaxBytes: number
  memorySwapMaxBytes: 0
  tasksMax: number
}

async function getProperty(
  call: ManagerCall,
  unitPath: string,
  iface: string,
  property: string
): Promise<unknown> {
  let body: unknown[]
  try {
    body = await call(systemdPropertyGet(unitPath, iface, property))
  } catch {
    throw new QualificationAdmissionError(
      'property_missing',
      `property_missing:${iface}.${property}`
    )
  }
  if (body.length !== 1) {
    throw new QualificationAdmissionError('property_shape', `property_shape:${property}`)
  }
  return body[0]
}

export async function readLiveManagerUnit(
  call: ManagerCall,
  pid: number
): Promise<LiveManagerUnit> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new QualificationAdmissionError('pid', 'pid')
  }
  let unitReply: unknown[]
  try {
    unitReply = await call(systemdManagerCall('GetUnitByPID', 'u', [pid]))
  } catch {
    throw new QualificationAdmissionError('GetUnitByPID_failed', 'GetUnitByPID_failed')
  }
  const unitPath = unitReply[0]
  if (unitReply.length !== 1 || typeof unitPath !== 'string' || !unitPath.startsWith('/org/freedesktop/systemd1/')) {
    throw new QualificationAdmissionError('unit_path', 'unit_path')
  }
  const unit = (property: string) => getProperty(call, unitPath, SYSTEMD_UNIT_IFACE, property)
  const service = (property: string) => getProperty(call, unitPath, SYSTEMD_SERVICE_IFACE, property)
  const type = requireExactString(await service('Type'), 'exec', 'unit_type')
  const restart = requireExactString(await service('Restart'), 'no', 'unit_restart_policy')
  const runtimeMaxSec = usecToSeconds(await service('RuntimeMaxUSec'), 'runtime_max')
  const randomized = rejectInfinity(
    requireBigInt(await service('RuntimeRandomizedExtraUSec'), 'runtime_random_extra'),
    'runtime_random_extra'
  )
  if (randomized !== 0n) {
    throw new QualificationAdmissionError('unit_restart_policy', 'runtime_random_extra')
  }
  const timeoutStopSec = usecToSeconds(await service('TimeoutStopUSec'), 'timeout_stop')
  requireEmptyExecArray(await service('ExecStop'), 'exec_stop')
  requireEmptyExecArray(await service('ExecStopPost'), 'exec_stop_post')
  const killMode = requireExactString(await service('KillMode'), 'control-group', 'unit_kill_mode')
  requireBooleanTrue(await service('SendSIGKILL'), 'send_sigkill')
  const controlGroup = await unit('ControlGroup')
  if (typeof controlGroup !== 'string' || !controlGroup.startsWith('/') || controlGroup.includes('..')) {
    throw new QualificationAdmissionError('control_group', 'control_group')
  }
  const invocationId = invocationIdFromBytes(await unit('InvocationID'))
  const activeEnter = rejectInfinity(
    requireBigInt(await unit('ActiveEnterTimestampMonotonic'), 'active_enter'),
    'active_enter'
  )
  try {
    const corroborate = await call(
      systemdManagerCall('GetUnitByInvocationID', 'ay', [Buffer.from(invocationId, 'hex')])
    )
    const corroboratePath = corroborate[0]
    if (corroborate.length !== 1 || typeof corroboratePath !== 'string' ||
        !/^\/org\/freedesktop\/systemd1\/unit\/[A-Za-z0-9_]+$/.test(corroboratePath) ||
        invocationIdFromBytes(await getProperty(call, corroboratePath, SYSTEMD_UNIT_IFACE, 'InvocationID')) !== invocationId ||
        await getProperty(call, corroboratePath, SYSTEMD_UNIT_IFACE, 'ControlGroup') !== controlGroup ||
        await getProperty(call, corroboratePath, SYSTEMD_UNIT_IFACE, 'Id') !==
          await getProperty(call, unitPath, SYSTEMD_UNIT_IFACE, 'Id')) {
      throw new QualificationAdmissionError('invocation_mismatch', 'invocation_mismatch')
    }
  } catch (error) {
    if (error instanceof QualificationAdmissionError) {
      throw error
    }
    const name = error instanceof DbusError ? error.errorName : ''
    if (name.includes('UnknownMethod') || name.includes('NOT_SUPPORTED') || name.includes('UnknownInterface')) {
      throw new QualificationAdmissionError(
        'GetUnitByInvocationID_unsupported',
        'GetUnitByInvocationID_unsupported'
      )
    }
    throw new QualificationAdmissionError('GetUnitByInvocationID_failed', 'GetUnitByInvocationID_failed')
  }
  const cpuQuotaPercent = cpuQuotaPercentFromPerSecUsec(await service('CPUQuotaPerSecUSec'))
  const memoryMaxBytes = memoryBytesFromUint64(await service('MemoryMax'), 'memory_max')
  const memorySwap = memoryBytesFromUint64(await service('MemorySwapMax'), 'memory_swap')
  if (memorySwap !== 0) {
    throw new QualificationAdmissionError('memory_swap_nonzero', 'memory_swap_nonzero')
  }
  const tasksMax = memoryBytesFromUint64(await service('TasksMax'), 'tasks_max')
  return {
    unitPath,
    type,
    restart,
    runtimeMaxSec,
    runtimeRandomizedExtraSec: 0,
    timeoutStopSec,
    execStop: null,
    execStopPost: null,
    killMode,
    sendSigkill: true,
    controlGroup,
    invocationId,
    activeEnterTimestampMonotonicUsec: activeEnter,
    cpuQuotaPercent,
    memoryMaxBytes,
    memorySwapMaxBytes: 0,
    tasksMax
  }
}
