export const QUALIFICATION_MANIFEST_SCHEMA =
  'orca.daemon-adapter-qualification.manifest/v1' as const
export const QUALIFICATION_REPORT_SCHEMA =
  'orca.daemon-adapter-qualification.report/v1' as const
export const QUALIFICATION_ENTRY_ID = 'daemon-adapter-qualification-entry' as const
export const MAX_QUALIFICATION_MANIFEST_BYTES = 65_536
export const QUALIFICATION_CPU_MAX = 1
export const QUALIFICATION_MEMORY_MAX_BYTES = 1_073_741_824
export const QUALIFICATION_SCRATCH_MAX_BYTES = 3_221_225_472
export const QUALIFICATION_TOTAL_BUDGET_MS = 20 * 60 * 1000
export const QUALIFICATION_PHASE_BUDGET_MS = 120 * 1000
export const PUBLISHED_PACKAGE_NOT_CERTIFIED = '1.4.308-14' as const

export type QualificationCase = 'discovery' | 'declined-handover'

export type QualificationPhaseName =
  | 'controller_admission'
  | 'artifact_identity'
  | 'endpoint_identity'
  | 'protocol_eligibility'
  | 'discovery'
  | 'attachment'
  | 'pre_io_identity'
  | 'command_response'
  | 'post_disconnect_continuity'
  | 'command_response_after'
  | 'live_handover_refusal'
  | 'cleanup'
  | 'child_local_cgroup_sanity'

export type QualificationPhaseStatus =
  | 'passed'
  | 'refused'
  | 'unsupported'
  | 'unobserved'
  | 'skipped'
  | 'failed'

export type QualificationEvidenceSource = 'controller_manager' | 'test_seam' | 'absent'

export type QualificationEndpointSpec = {
  protocolVersion: number
  socketName: string
  tokenName: string
  pidName: string
}

export type QualificationIsolationSpec = {
  runIdentity: string
  cgroupPath: string
  cpuMax: number
  memoryMaxBytes: number
  pidsMax: number
  scratchMaxBytes: number
}

export type QualificationManifest = {
  schema: typeof QUALIFICATION_MANIFEST_SCHEMA
  runId: string
  createdAtUnixMs: number
  expiresAtUnixMs: number
  phaseBudgetMs: number
  case: QualificationCase
  source: {
    commit: string
    entryId: typeof QUALIFICATION_ENTRY_ID
  }
  package: {
    candidateSha256: string
    legacySha256: string
    protocolVersions: {
      legacy: number
      current: number
    }
  }
  root: {
    path: string
  }
  paths: {
    runtimeDir: string
    historyDir: string
    logDir: string
  }
  endpoints: {
    legacy: QualificationEndpointSpec
    current: QualificationEndpointSpec | null
  }
  session: {
    sessionId: string
    incarnationId: string
    pid: number
    startTicks: string
    ptyPath: string
  }
  isolation: QualificationIsolationSpec
}

export type QualificationPhase = {
  name: QualificationPhaseName
  status: QualificationPhaseStatus
  reason?: string
  atUnixMs?: number
}

export type QualificationReport = {
  schema: typeof QUALIFICATION_REPORT_SCHEMA
  outcome: 'completed' | 'refused' | 'unsupported' | 'failed'
  runtimeAvailability: 'unsupported' | 'controller_admitted'
  evidenceSource: QualificationEvidenceSource
  entry: {
    id: typeof QUALIFICATION_ENTRY_ID
    sourceCommit: string
    cannotCertifyPublished: typeof PUBLISHED_PACKAGE_NOT_CERTIFIED
    candidateProtocol: number
    historicalProtocols: { legacy: 69; current: 74 }
  }
  candidate: {
    packageSha256: string
    legacySha256: string
    protocolVersions: { legacy: number; current: number }
  }
  manifest: {
    runId: string
    case: QualificationCase
    expiresAtUnixMs: number
  }
  phases: QualificationPhase[]
  coverage: Record<QualificationPhaseName, QualificationPhaseStatus> & {
    published30814DesktopMigration: 'not_certified'
  }
  blockers: string[]
  producerExclusivity: 'controller_declared_not_proven_by_child'
}
