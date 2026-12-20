import type { AgentSessionLaunchAccountProof } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionProcessIdentity } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export type AgentSessionAcquisition = {
  process: AgentSessionProcessIdentity
  /** Spawn-time handles only; protocol handles come from open. */
  link?: AgentSessionProviderHandleLink
  /** Exact host-local child identity, even when acquisitions reuse a durable fence. */
  acquisitionGeneration: string
  /** Required discriminated account proof from the winning connection or reattach. */
  launchAccount: AgentSessionLaunchAccountProof
  /** Operational saved-account key when the home alone can't say (see `launchAccountKey`). */
  accountKey?: string
  /** Selection the launch was prepared for, when a failed restore leaves `accountKey` elsewhere. */
  accountTarget?: string
}
