import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { parseInheritedAdmissionJson } from './daemon-adapter-qualification-stdin'
import {
  CONTROL_MAX_INPUT_BYTES, CONTROL_PROBE_MS, CONTROL_TOTAL_MS, exactControlObject, type ControlPlan
} from './daemon-adapter-qualification-control-plan'

export const CONTROL_BOOTSTRAP_SCHEMA = 'orca.daemon-adapter-qualification.inert-bootstrap/v1'

export function buildControlBootstrap(plan: ControlPlan): Buffer {
  const probe = plan.artifacts.files.find((file) => file.name === 'daemon-adapter-qualification-inert-entry.js')
  if (!probe) {
    throw new QualificationAdmissionError('control_bootstrap', 'control_bootstrap')
  }
  return Buffer.from(JSON.stringify({ schema: CONTROL_BOOTSTRAP_SCHEMA, mode: 'inert-normal-exit',
    runId: plan.runId, probeSha256: probe.sha256, expiresAtUnixMs: plan.expiresAtUnixMs,
    waitMs: CONTROL_PROBE_MS }), 'utf8')
}

export function parseControlBootstrap(raw: Buffer, nowUnixMs: number): { waitMs: number } {
  if (raw.byteLength === 0 || raw.byteLength > CONTROL_MAX_INPUT_BYTES) {
    throw new QualificationAdmissionError('control_bootstrap', 'control_bootstrap')
  }
  const value = exactControlObject(parseInheritedAdmissionJson(raw), [
    'schema', 'mode', 'runId', 'probeSha256', 'expiresAtUnixMs', 'waitMs'
  ])
  if (value.schema !== CONTROL_BOOTSTRAP_SCHEMA || value.mode !== 'inert-normal-exit' ||
      typeof value.runId !== 'string' || !/^[0-9a-f]{32}$/.test(value.runId) ||
      typeof value.probeSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.probeSha256) ||
      typeof value.expiresAtUnixMs !== 'number' || !Number.isSafeInteger(value.expiresAtUnixMs) ||
      !Number.isSafeInteger(nowUnixMs) || value.expiresAtUnixMs - nowUnixMs < CONTROL_PROBE_MS ||
      value.expiresAtUnixMs - nowUnixMs > CONTROL_TOTAL_MS || value.waitMs !== CONTROL_PROBE_MS) {
    throw new QualificationAdmissionError('control_bootstrap', 'control_bootstrap')
  }
  return { waitMs: CONTROL_PROBE_MS }
}
