import { QualificationAdmissionError, secretFreeErrorMessage } from './daemon-adapter-qualification-errors'
import {
  attachIsContinuity,
  collectMarker,
  delegateAdapter,
  failurePhase,
  observeExactIdentity,
  selectMatchingSyntheticSession,
  type AdapterObservationResult,
  type QualificationAdapterSurface
} from './daemon-adapter-qualification-adapter'
import type { ProcessIdentity, ProcessIdentityObserver } from './daemon-adapter-qualification-identity'
import { defaultPhaseClock, type PhaseClock } from './daemon-adapter-qualification-marker'
import type { QualificationManifest, QualificationPhase, QualificationPhaseName } from './daemon-adapter-qualification-types'

export type {
  AdapterObservationResult,
  QualificationAdapterSurface,
  QualificationAttachResult,
  SessionIdentityMatch
} from './daemon-adapter-qualification-adapter'
export { selectMatchingSyntheticSession } from './daemon-adapter-qualification-adapter'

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
