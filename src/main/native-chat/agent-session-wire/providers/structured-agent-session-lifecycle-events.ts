import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionProviderOpenResult } from '../startup/structured-agent-session-provider-open-contract'

export type StructuredAgentSessionEndedEvent = {
  type: 'ended'
  sessionId: string
  /** Log only; failure supplies user-facing wording. */
  reason: string
  /** Absent means provider exit without extra detail; host faults retain their own classification. */
  failure?: SubmissionRejectionFact
  cause: 'unexpected-exit' | 'requested-close'
  /** An unexpected exit Orca caused by stopping the agent after its own failure; log only. */
  closedByOrca?: true
  deathEvidenceKind?: 'kill-delivered'
  /** Execution-host observations from a requested provider close, when available. */
  processExit?: {
    root: 'live' | 'unverifiable' | 'exited'
    workload: 'live' | 'unverifiable' | 'exited'
  }
  fence: number
  acquisitionGeneration: string
  /** Observed child exit supplies interrupted-turn end time. */
  observedAt?: number
  /** Failed startup proves none of its handed-over work ran. */
  startupUnanswered?: true
  /** A kept agent that had ended before this acquisition reattached it: no send reached it. */
  endedBeforeAcquire?: true
}

/** Readiness never waits for optional option reports. */
export type StructuredAgentSessionOptionsReportedEvent =
  StructuredAgentSessionProviderOpenResult & {
    type: 'options-reported'
    sessionId: string
    fence: number
    acquisitionGeneration: string
  }

export type StructuredAgentSessionLifecycleEvent =
  | StructuredAgentSessionEndedEvent
  | StructuredAgentSessionOptionsReportedEvent
  | StructuredAgentSessionRetiringEvent

/** A logical failure stops input immediately; only a later ended event proves writer death. */
export type StructuredAgentSessionRetiringEvent = {
  type: 'retiring'
  sessionId: string
  reason: string
  failure: SubmissionRejectionFact
  fence: number
  acquisitionGeneration: string
  observedAt: number
}
