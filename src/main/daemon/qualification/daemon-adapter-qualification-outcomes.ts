import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type {
  QualificationCase,
  QualificationPhase,
  QualificationPhaseName,
  QualificationPhaseStatus,
  QualificationReport
} from './daemon-adapter-qualification-types'

export const DISCOVERY_REQUIRED_PHASES: readonly QualificationPhaseName[] = [
  'controller_admission',
  'artifact_identity',
  'endpoint_identity',
  'protocol_eligibility',
  'discovery',
  'attachment',
  'pre_io_identity',
  'command_response',
  'post_disconnect_continuity',
  'command_response_after',
  'cleanup'
]

export const ELIGIBLE_REFUSAL_REQUIRED_PHASES: readonly QualificationPhaseName[] = [
  ...DISCOVERY_REQUIRED_PHASES,
  'live_handover_refusal'
]

export function requiredPhasesFor(qualCase: QualificationCase): readonly QualificationPhaseName[] {
  return qualCase === 'declined-handover' ? ELIGIBLE_REFUSAL_REQUIRED_PHASES : DISCOVERY_REQUIRED_PHASES
}

export function classifyProtocolEligibility(input: {
  legacyProtocol: number
  currentProtocol: number
  rustPtyHandoverProtocol: number
}): QualificationPhase {
  const eligible =
    input.legacyProtocol >= input.rustPtyHandoverProtocol &&
    input.currentProtocol > input.legacyProtocol
  return {
    name: 'protocol_eligibility',
    status: 'passed',
    reason: eligible
      ? `eligible:legacy=${input.legacyProtocol}:current=${input.currentProtocol}`
      : `ineligible:legacy=${input.legacyProtocol}:rust_pty_handover=${input.rustPtyHandoverProtocol}:current=${input.currentProtocol}`
  }
}

export function classifyLiveHandoverRefusal(input: {
  protocolEligible: boolean
  declineReason: string | null
}): QualificationPhase {
  if (!input.protocolEligible) {
    return {
      name: 'live_handover_refusal',
      status: 'unsupported',
      reason: 'protocol_ineligible'
    }
  }
  if (!input.declineReason) {
    return {
      name: 'live_handover_refusal',
      status: 'failed',
      reason: 'handover_not_declined'
    }
  }
  const nodeTopology =
    input.declineReason.includes('terminal host process record') ||
    input.declineReason.includes('could not locate the running terminal host') ||
    input.declineReason.includes('terminal host scope')
  if (!nodeTopology) {
    return {
      name: 'live_handover_refusal',
      status: 'failed',
      reason: `unexpected_decline:${input.declineReason}`
    }
  }
  return {
    name: 'live_handover_refusal',
    status: 'passed',
    reason: `node_topology:${input.declineReason}`
  }
}

export function protocolPairIsEligible(
  legacyProtocol: number,
  currentProtocol: number,
  rustPtyHandoverProtocol = RUST_PTY_HANDOVER_PROTOCOL_VERSION
): boolean {
  return legacyProtocol >= rustPtyHandoverProtocol && currentProtocol > legacyProtocol
}

const PHASE_NAMES: ReadonlySet<QualificationPhaseName> = new Set([
  'controller_admission',
  'artifact_identity',
  'endpoint_identity',
  'protocol_eligibility',
  'discovery',
  'attachment',
  'pre_io_identity',
  'command_response',
  'post_disconnect_continuity',
  'command_response_after',
  'live_handover_refusal',
  'cleanup',
  'child_local_cgroup_sanity'
])

const PHASE_STATUSES: ReadonlySet<QualificationPhaseStatus> = new Set([
  'passed',
  'refused',
  'unsupported',
  'unobserved',
  'skipped',
  'failed'
])

const STATUS_RANK: Record<QualificationPhaseStatus, number> = {
  refused: 5,
  failed: 4,
  unsupported: 3,
  unobserved: 2,
  skipped: 1,
  passed: 0
}

function worseStatus(
  left: QualificationPhaseStatus,
  right: QualificationPhaseStatus
): QualificationPhaseStatus {
  return STATUS_RANK[left] >= STATUS_RANK[right] ? left : right
}

export function decideQualificationOutcome(
  qualCase: QualificationCase,
  phases: readonly QualificationPhase[]
): { outcome: QualificationReport['outcome']; blockers: string[] } {
  const blockers: string[] = []
  const byName = new Map<QualificationPhaseName, QualificationPhase>()
  let duplicates = false
  for (const phase of phases) {
    if (!PHASE_NAMES.has(phase.name) || !PHASE_STATUSES.has(phase.status)) {
      blockers.push(`unknown_phase_or_status:${String(phase.name)}`)
      continue
    }
    const previous = byName.get(phase.name)
    if (previous) {
      duplicates = true
      byName.set(phase.name, {
        ...previous,
        status: worseStatus(previous.status, phase.status),
        reason: previous.status === worseStatus(previous.status, phase.status) ? previous.reason : phase.reason
      })
    } else {
      byName.set(phase.name, phase)
    }
  }
  if (duplicates) {
    blockers.push('duplicate_phase')
  }
  for (const name of requiredPhasesFor(qualCase)) {
    const phase = byName.get(name)
    if (!phase) {
      blockers.push(`${name}:missing`)
      continue
    }
    if (phase.status !== 'passed') {
      blockers.push(`${name}:${phase.status}${phase.reason ? `:${phase.reason}` : ''}`)
    }
  }
  if (blockers.some((item) => item === 'duplicate_phase' || item.includes(':failed') || item.startsWith('unknown_'))) {
    return { outcome: 'failed', blockers }
  }
  if (blockers.some((item) => item.includes(':refused'))) {
    return { outcome: 'refused', blockers }
  }
  if (blockers.length > 0) {
    const unsupported = blockers.every(
      (item) =>
        item.includes(':unsupported') ||
        item.includes(':unobserved') ||
        item.includes(':skipped') ||
        item.includes(':missing')
    )
    return { outcome: unsupported ? 'unsupported' : 'failed', blockers }
  }
  return { outcome: 'completed', blockers }
}

export function coverageFromPhases(
  phases: readonly QualificationPhase[]
): Record<QualificationPhaseName, QualificationPhaseStatus> {
  const names = [...PHASE_NAMES]
  const byName = new Map<QualificationPhaseName, QualificationPhaseStatus>()
  for (const phase of phases) {
    if (!PHASE_NAMES.has(phase.name) || !PHASE_STATUSES.has(phase.status)) {
      continue
    }
    const previous = byName.get(phase.name)
    byName.set(phase.name, previous ? worseStatus(previous, phase.status) : phase.status)
  }
  return Object.fromEntries(names.map((name) => [name, byName.get(name) ?? 'unobserved'])) as Record<
    QualificationPhaseName,
    QualificationPhaseStatus
  >
}
