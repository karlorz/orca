import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { controllerRuntimeCapability } from './daemon-adapter-qualification-controller'
import { redactSecretLike } from './daemon-adapter-qualification-errors'
import { coverageFromPhases, decideQualificationOutcome } from './daemon-adapter-qualification-outcomes'
import {
  PUBLISHED_PACKAGE_NOT_CERTIFIED,
  QUALIFICATION_ENTRY_ID,
  QUALIFICATION_REPORT_SCHEMA,
  type QualificationEvidenceSource,
  type QualificationManifest,
  type QualificationPhase,
  type QualificationReport
} from './daemon-adapter-qualification-types'

export type ReportFinalization = 'child_partial' | 'controller_authoritative'

export function buildQualificationReport(input: {
  manifest: QualificationManifest
  phases: QualificationPhase[]
  evidenceSource: QualificationEvidenceSource
  finalization: ReportFinalization
}): QualificationReport {
  const decided = decideQualificationOutcome(input.manifest.case, input.phases)
  const capability = controllerRuntimeCapability()
  const authoritative =
    input.finalization === 'controller_authoritative' &&
    capability.admitsRuntime &&
    input.evidenceSource === 'controller_manager'
  const outcome = authoritative ? decided.outcome : decided.outcome === 'completed' ? 'unsupported' : decided.outcome
  const blockers = authoritative
    ? decided.blockers
    : [...decided.blockers, `runtime:${capability.reason}`]
  return {
    schema: QUALIFICATION_REPORT_SCHEMA,
    outcome,
    runtimeAvailability: 'unsupported',
    evidenceSource: input.evidenceSource,
    entry: {
      id: QUALIFICATION_ENTRY_ID,
      sourceCommit: input.manifest.source.commit,
      cannotCertifyPublished: PUBLISHED_PACKAGE_NOT_CERTIFIED,
      candidateProtocol: PROTOCOL_VERSION,
      historicalProtocols: { legacy: 69, current: 74 }
    },
    candidate: {
      packageSha256: input.manifest.package.candidateSha256,
      legacySha256: input.manifest.package.legacySha256,
      protocolVersions: { ...input.manifest.package.protocolVersions }
    },
    manifest: {
      runId: input.manifest.runId,
      case: input.manifest.case,
      expiresAtUnixMs: input.manifest.expiresAtUnixMs
    },
    phases: input.phases.map((phase) => ({
      name: phase.name,
      status: phase.status,
      ...(phase.reason ? { reason: redactSecretLike(phase.reason) } : {}),
      ...(phase.atUnixMs !== undefined ? { atUnixMs: phase.atUnixMs } : {})
    })),
    coverage: {
      ...coverageFromPhases(input.phases),
      published30814DesktopMigration: 'not_certified'
    },
    blockers: blockers.map(redactSecretLike),
    producerExclusivity: 'controller_declared_not_proven_by_child'
  }
}

export function stringifyQualificationReport(report: QualificationReport): string {
  return `${JSON.stringify(report)}\n`
}
