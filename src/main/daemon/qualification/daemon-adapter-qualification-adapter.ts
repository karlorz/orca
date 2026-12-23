import type { PtySpawnResult } from '../../providers/pty/spawn-result'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import {
  assertIdentityMatch,
  type ProcessIdentity,
  type ProcessIdentityObserver
} from './daemon-adapter-qualification-identity'
import {
  buildMarkerCommand,
  collectBoundedFramedResponse,
  markerMatchIsPass,
  type PhaseClock
} from './daemon-adapter-qualification-marker'
import type { QualificationPhase, QualificationPhaseName } from './daemon-adapter-qualification-types'

export type SessionIdentityMatch = {
  sessionId: string
  incarnationId: string
  pid: number
}

export function selectMatchingSyntheticSession(
  processes: readonly {
    id: string
    incarnationId?: string
    rootProcessId?: number
  }[],
  expected: { sessionId: string; incarnationId: string }
): SessionIdentityMatch {
  const matches = processes.filter((process) => process.id === expected.sessionId)
  if (matches.length === 0) {
    throw new QualificationAdmissionError('synthetic_session_missing', 'synthetic_session_missing')
  }
  if (matches.length !== 1) {
    throw new QualificationAdmissionError('synthetic_session_ambiguous', 'synthetic_session_ambiguous')
  }
  const match = matches[0]!
  if (match.incarnationId !== expected.incarnationId) {
    throw new QualificationAdmissionError('synthetic_incarnation_mismatch', 'synthetic_incarnation_mismatch')
  }
  if (typeof match.rootProcessId !== 'number' || match.rootProcessId <= 0) {
    throw new QualificationAdmissionError('synthetic_pid_missing', 'synthetic_pid_missing')
  }
  return {
    sessionId: match.id,
    incarnationId: expected.incarnationId,
    pid: match.rootProcessId
  }
}

export type QualificationAttachResult = Pick<PtySpawnResult, 'id' | 'incarnationId' | 'isReattach' | 'pid'>

/** Test-only adapter surface. Production DaemonPtyAdapter is not wired while runtime is unsupported. */
export type QualificationAdapterSurface = {
  protocolVersion: number
  listProcesses: (opts?: {
    ptyIds?: readonly string[]
    targetOwnerOnly?: boolean
  }) => Promise<
    readonly {
      id: string
      incarnationId?: string
      rootProcessId?: number
    }[]
  >
  spawn: (opts: {
    sessionId: string
    cols: number
    rows: number
    attachOnly: true
    expectedIncarnationId: string
    expectedIncarnationIsAuthoritative: true
  }) => Promise<QualificationAttachResult>
  write: (id: string, data: string) => void
  onData: (cb: (payload: { id: string; data: string }) => void) => () => void
  disconnectOnly: () => Promise<void>
}

export type AdapterObservationResult = {
  phases: QualificationPhase[]
  writes: string[]
  cleanupErrors: string[]
  failed?: { phase: QualificationPhaseName; reason: string }
}

export function delegateAdapter(
  adapter: QualificationAdapterSurface,
  write: (id: string, data: string) => void
): QualificationAdapterSurface {
  return {
    protocolVersion: adapter.protocolVersion,
    listProcesses: (opts) => adapter.listProcesses(opts),
    spawn: (opts) => adapter.spawn(opts),
    write,
    onData: (cb) => adapter.onData(cb),
    disconnectOnly: () => adapter.disconnectOnly()
  }
}

export function attachIsContinuity(result: QualificationAttachResult, expected: ProcessIdentity): void {
  if (result.id !== expected.sessionId) {
    throw new QualificationAdmissionError('attach_session_mismatch', 'attach_session_mismatch')
  }
  if (result.incarnationId !== expected.incarnationId) {
    throw new QualificationAdmissionError('attach_incarnation_mismatch', 'attach_incarnation_mismatch')
  }
  if (result.isReattach !== true) {
    throw new QualificationAdmissionError('attach_created_session', 'attach_created_session')
  }
}

export function failurePhase(code: string, fallback: QualificationPhaseName): QualificationPhaseName {
  if (code.startsWith('post_disconnect') || code.includes('post_disconnect')) {
    return 'post_disconnect_continuity'
  }
  if (code.startsWith('post_attach')) {
    return 'attachment'
  }
  if (code.startsWith('pre_write_after')) {
    return 'command_response_after'
  }
  if (
    code.startsWith('pre_write') ||
    code.startsWith('pre_io') ||
    code.includes('pre_io') ||
    code === 'identity_unobserved'
  ) {
    return 'pre_io_identity'
  }
  if (code.startsWith('attach') || code === 'attach_created_session' || code === 'attach_incarnation_mismatch') {
    return 'attachment'
  }
  if (code.includes('marker') || code.includes('command_response')) {
    return fallback
  }
  if (code.includes('cleanup') || code.includes('disconnect')) {
    return 'cleanup'
  }
  return fallback
}

export async function observeExactIdentity(
  observer: ProcessIdentityObserver,
  pid: number,
  expected: ProcessIdentity,
  code: string
): Promise<ProcessIdentity> {
  const observed = await observer(pid)
  if (!observed) {
    throw new QualificationAdmissionError('identity_unobserved', 'identity_unobserved')
  }
  const full: ProcessIdentity = {
    ...observed,
    sessionId: expected.sessionId,
    incarnationId: expected.incarnationId
  }
  assertIdentityMatch(full, expected, code)
  return full
}

export async function collectMarker(
  adapter: QualificationAdapterSurface,
  sessionId: string,
  correlation: string,
  phase: 'command_response' | 'command_response_after',
  deadlineMs: number,
  clock: PhaseClock
): Promise<QualificationPhase> {
  const marker = buildMarkerCommand(correlation)
  const collected = await collectBoundedFramedResponse({
    subscribe: (cb) =>
      adapter.onData((payload) => {
        if (payload.id === sessionId) {
          cb(payload.data)
        }
      }),
    write: () => {
      adapter.write(sessionId, `${marker.command}\n`)
    },
    command: marker.command,
    expectedLine: marker.expectedLine,
    deadlineMs: clock.nowMs() + deadlineMs,
    clock
  })
  return {
    name: phase,
    status: markerMatchIsPass(collected.match) ? 'passed' : 'failed',
    reason: collected.match === 'passed' ? undefined : collected.match
  }
}
