import type { PtySpawnResult } from '../../providers/pty/spawn-result'
import { QualificationAdmissionError, secretFreeErrorMessage } from './daemon-adapter-qualification-errors'
import {
  assertIdentityMatch,
  type ProcessIdentity,
  type ProcessIdentityObserver
} from './daemon-adapter-qualification-identity'
import {
  buildMarkerCommand,
  collectBoundedFramedResponse,
  defaultPhaseClock,
  markerMatchIsPass,
  type PhaseClock
} from './daemon-adapter-qualification-marker'
import type {
  QualificationManifest,
  QualificationPhase,
  QualificationPhaseName
} from './daemon-adapter-qualification-types'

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
    ReadonlyArray<{
      id: string
      incarnationId?: string
      rootProcessId?: number
    }>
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

function delegateAdapter(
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

function attachIsContinuity(result: QualificationAttachResult, expected: ProcessIdentity): void {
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

function failurePhase(code: string, fallback: QualificationPhaseName): QualificationPhaseName {
  if (code.startsWith('post_disconnect') || code.includes('post_disconnect')) {
    return 'post_disconnect_continuity'
  }
  if (code.startsWith('attach') || code === 'attach_created_session' || code === 'attach_incarnation_mismatch') {
    return 'attachment'
  }
  if (code.startsWith('pre_io') || code.includes('pre_io') || code === 'identity_unobserved') {
    return 'pre_io_identity'
  }
  if (code.includes('marker') || code.includes('command_response')) {
    return fallback
  }
  if (code.includes('cleanup') || code.includes('disconnect')) {
    return 'cleanup'
  }
  return fallback
}

async function observeExactIdentity(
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

async function collectMarker(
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

export async function runAdapterObservationScript(input: {
  manifest: QualificationManifest
  expectedIdentity: ProcessIdentity
  openAdapter: () => Promise<QualificationAdapterSurface>
  observeIdentity: ProcessIdentityObserver
  correlationBefore: string
  correlationAfter: string
  clock?: PhaseClock
  phaseDeadlineMs?: number
}): Promise<AdapterObservationResult> {
  const phases: QualificationPhase[] = []
  const writes: string[] = []
  const cleanupErrors: string[] = []
  const result: AdapterObservationResult = { phases, writes, cleanupErrors }
  const adapters: QualificationAdapterSurface[] = []
  const clock = input.clock ?? defaultPhaseClock
  const deadlineMs = input.phaseDeadlineMs ?? input.manifest.phaseBudgetMs
  let stage: QualificationPhaseName = 'pre_io_identity'

  const disconnectAll = async () => {
    for (const adapter of adapters.splice(0)) {
      try {
        await adapter.disconnectOnly()
      } catch {
        cleanupErrors.push('disconnect_failed')
      }
    }
  }

  if (input.correlationBefore === input.correlationAfter) {
    result.phases.push({ name: 'command_response', status: 'failed', reason: 'correlation_reuse' })
    result.failed = { phase: 'command_response', reason: 'correlation_reuse' }
    return result
  }

  const recordWrite = (adapter: QualificationAdapterSurface, id: string, data: string) => {
    writes.push(data)
    adapter.write(id, data)
  }

  try {
    const adapter = await input.openAdapter()
    adapters.push(adapter)
    const listed = await adapter.listProcesses({
      ptyIds: [input.manifest.session.sessionId],
      targetOwnerOnly: true
    })
    const matched = selectMatchingSyntheticSession(listed, input.manifest.session)
    if (matched.pid !== input.expectedIdentity.pid) {
      throw new QualificationAdmissionError('synthetic_pid_mismatch', 'synthetic_pid_mismatch')
    }
    await observeExactIdentity(
      input.observeIdentity,
      matched.pid,
      input.expectedIdentity,
      'pre_io_identity_mismatch'
    )
    phases.push({ name: 'pre_io_identity', status: 'passed' })

    stage = 'attachment'
    const spawned = await adapter.spawn({
      sessionId: input.manifest.session.sessionId,
      cols: 80,
      rows: 24,
      attachOnly: true,
      expectedIncarnationId: input.manifest.session.incarnationId,
      expectedIncarnationIsAuthoritative: true
    })
    attachIsContinuity(spawned, input.expectedIdentity)
    await observeExactIdentity(
      input.observeIdentity,
      matched.pid,
      input.expectedIdentity,
      'post_attach_identity_mismatch'
    )
    phases.push({ name: 'attachment', status: 'passed' })
    phases.push({ name: 'discovery', status: 'passed' })

    stage = 'command_response'
    await observeExactIdentity(
      input.observeIdentity,
      matched.pid,
      input.expectedIdentity,
      'pre_write_identity_mismatch'
    )
    const writing = delegateAdapter(adapter, (id, data) => recordWrite(adapter, id, data))
    phases.push(
      await collectMarker(writing, matched.sessionId, input.correlationBefore, 'command_response', deadlineMs, clock)
    )
    if (phases.at(-1)?.status !== 'passed') {
      result.failed = { phase: 'command_response', reason: phases.at(-1)?.reason ?? 'command_response' }
      return result
    }

    await disconnectAll()
    stage = 'post_disconnect_continuity'
    const afterAdapter = await input.openAdapter()
    adapters.push(afterAdapter)
    const afterListed = await afterAdapter.listProcesses({
      ptyIds: [input.manifest.session.sessionId],
      targetOwnerOnly: true
    })
    const afterMatch = selectMatchingSyntheticSession(afterListed, input.manifest.session)
    await observeExactIdentity(
      input.observeIdentity,
      afterMatch.pid,
      input.expectedIdentity,
      'post_disconnect_identity_mismatch'
    )
    const afterSpawned = await afterAdapter.spawn({
      sessionId: input.manifest.session.sessionId,
      cols: 80,
      rows: 24,
      attachOnly: true,
      expectedIncarnationId: input.manifest.session.incarnationId,
      expectedIncarnationIsAuthoritative: true
    })
    attachIsContinuity(afterSpawned, input.expectedIdentity)
    await observeExactIdentity(
      input.observeIdentity,
      afterMatch.pid,
      input.expectedIdentity,
      'post_disconnect_attach_identity_mismatch'
    )
    phases.push({ name: 'post_disconnect_continuity', status: 'passed' })

    stage = 'command_response_after'
    await observeExactIdentity(
      input.observeIdentity,
      afterMatch.pid,
      input.expectedIdentity,
      'pre_write_after_identity_mismatch'
    )
    const afterWriting = delegateAdapter(afterAdapter, (id, data) => recordWrite(afterAdapter, id, data))
    phases.push(
      await collectMarker(
        afterWriting,
        afterMatch.sessionId,
        input.correlationAfter,
        'command_response_after',
        deadlineMs,
        clock
      )
    )
    if (phases.at(-1)?.status !== 'passed') {
      result.failed = { phase: 'command_response_after', reason: phases.at(-1)?.reason ?? 'command_response_after' }
    }
    return result
  } catch (error) {
    const reason =
      error instanceof QualificationAdmissionError ? error.code : secretFreeErrorMessage(error)
    const phase = failurePhase(reason, stage)
    const existingPhase = phases.findIndex((entry) => entry.name === phase)
    const refused: QualificationPhase = { name: phase, status: 'refused', reason }
    if (existingPhase === -1) {
      phases.push(refused)
    } else {
      phases[existingPhase] = refused
    }
    result.failed = { phase, reason }
    return result
  } finally {
    await disconnectAll()
    if (cleanupErrors.length > 0) {
      phases.push({ name: 'cleanup', status: 'failed', reason: 'disconnect_failed' })
      result.failed = { phase: 'cleanup', reason: 'disconnect_failed' }
    }
  }
}

export async function runLiveAdapterPhases(): Promise<never> {
  throw new QualificationAdmissionError(
    'runtime_unavailable',
    'runtime_unavailable:controller_manager_transport_absent'
  )
}
