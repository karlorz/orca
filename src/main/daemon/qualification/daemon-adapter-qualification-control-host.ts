import { readKernelBootId } from './daemon-adapter-qualification-boot-id'
import {
  assertControlUidIdle, captureControlKernel, confirmControlKernel, observeControlCleanup
} from './daemon-adapter-qualification-control-kernel'
import { preflightControlFiles, reserveControlEvidence } from './daemon-adapter-qualification-control-files'

export type ControlHost = {
  nowUnixMs(): number
  readBootId: typeof readKernelBootId
  preflightFiles: typeof preflightControlFiles
  reserveEvidence: typeof reserveControlEvidence
  assertUidIdle: typeof assertControlUidIdle
  captureKernel: typeof captureControlKernel
  confirmKernel: typeof confirmControlKernel
  observeCleanup: typeof observeControlCleanup
}

export const controlHost: ControlHost = {
  nowUnixMs: () => Date.now(),
  readBootId: readKernelBootId,
  preflightFiles: preflightControlFiles,
  reserveEvidence: reserveControlEvidence,
  assertUidIdle: assertControlUidIdle,
  captureKernel: captureControlKernel,
  confirmKernel: confirmControlKernel,
  observeCleanup: observeControlCleanup
}
