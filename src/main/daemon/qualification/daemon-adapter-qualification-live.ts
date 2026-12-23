import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { readKernelBootId } from './daemon-adapter-qualification-boot-id'
import { boundedUint64ToNumber } from './daemon-adapter-qualification-manager-decode'
import type { ControllerUnitObservation } from './daemon-adapter-qualification-controller'
import { readLiveManagerUnit, type LiveManagerUnit } from './daemon-adapter-qualification-manager-read'
import { openSystemManagerBus, type ManagerCall } from './daemon-adapter-qualification-system-bus'

export function controllerUnitFromLive(unit: LiveManagerUnit, bootId: string): ControllerUnitObservation {
  return {
    type: unit.type,
    runtimeMaxSec: unit.runtimeMaxSec,
    runtimeRandomizedExtraSec: 0,
    restart: unit.restart,
    killMode: unit.killMode,
    sendSigkill: true,
    timeoutStopSec: unit.timeoutStopSec,
    execStop: unit.execStop,
    execStopPost: unit.execStopPost,
    cpuQuotaPercent: unit.cpuQuotaPercent,
    memoryMaxBytes: unit.memoryMaxBytes,
    memorySwapMaxBytes: 0,
    tasksMax: unit.tasksMax,
    controlGroup: unit.controlGroup,
    invocationId: unit.invocationId,
    bootId
  }
}

export type LiveManagerObservation =
  | { status: 'unsupported'; reason: string }
  | { status: 'observed'; unit: LiveManagerUnit; bootId: string; monotonicActivationMs: number }

export async function observeLiveManager(options: {
  uid: number
  pid: number
  timeoutMs?: number
  call?: ManagerCall
  readBootId?: () => Promise<string>
}): Promise<LiveManagerObservation> {
  const timeoutMs = options.timeoutMs ?? 5_000
  try {
    if (options.call) {
      const unit = await readLiveManagerUnit(options.call, options.pid)
      const bootId = await (options.readBootId ?? readKernelBootId)()
      return {
        status: 'observed',
        unit,
        bootId,
        monotonicActivationMs: boundedUint64ToNumber(unit.activeEnterTimestampMonotonicUsec / 1000n, 'active_enter')
      }
    }
    const bus = await openSystemManagerBus({ uid: options.uid, timeoutMs })
    try {
      const unit = await readLiveManagerUnit(bus.call, options.pid)
      const bootId = await (options.readBootId ?? readKernelBootId)()
      return {
        status: 'observed',
        unit,
        bootId,
        monotonicActivationMs: boundedUint64ToNumber(unit.activeEnterTimestampMonotonicUsec / 1000n, 'active_enter')
      }
    } finally {
      bus.close()
    }
  } catch (error) {
    const reason = error instanceof QualificationAdmissionError ? error.message : 'manager_read_failed'
    return { status: 'unsupported', reason }
  }
}
