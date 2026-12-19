import type {
  DelegatedPhoneServerOfferParams,
  DelegatedPhoneServerOfferResult
} from '../../../shared/remote-runtime/pairing/delegated-phone-server-offer-contract'
import type { PairedDesktopMobileOffersRpcContext } from '../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import type { DeclareOrcaAccountParams } from '../../../shared/remote-runtime/pairing/paired-desktop-account-contract'
import type { RuntimeClientCapabilities } from './callers/runtime-client-capabilities'
import type { AgentLaunchResult } from '../../../shared/agent-launch/contracts/agent-launch-intent'
import type { TerminalStreamFrame } from '../../../shared/terminal/stream/terminal-stream-protocol'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { RelayPhoneReader } from '../mobile-desktop-relay/mobile-relay-host-rows-announcer'
import type { OrchestrationCompatibilityCallerAuthority } from '../orchestration/terminal-authority/orchestration-compatibility-authority'
import type { StructuredAgentCliSourceEvidence } from '../../native-chat/conversation-adoption/structured-agent-cli-source'
import type {
  DeviceCredentialInstalled,
  PairingGetEndpointsParams,
  PairingGetEndpointsResult,
  PairingProvisionRelayParams
} from '../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { RuntimeCapability } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { PairedServerCatalog } from '../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import type {
  MobileRelayHostsListResult,
  MobileRelayHostWorktreesResult,
  RelayHostWorktreesOptions
} from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  DelegatedPhone,
  DelegatedMobileDeviceSyncResult
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import type { OrchestrationCompatibilityEvidence } from '../../../shared/orchestration/orchestration-compatibility-evidence'
import type { OrchestrationEntryCaller } from '../orchestration/addressing/orchestration-caller-identity'
import type { RpcCallerIdentity } from './callers/rpc-caller-identity'
import type { OrcadPeerDesktopsResult } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-peer-desktops-contract'
import type { RpcBinarySender } from './transports/rpc-binary-sender'
import type { RpcCallerScope } from './callers/rpc-caller-scope'
import type {
  RegisterDeviceKeyParams,
  RegisterDeviceKeyResult
} from '../../../shared/remote-runtime/pairing/device-key-registration-contract'
import type {
  PairingCreateOfferParams,
  PairingCreateOfferResult
} from '../../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import type {
  PairingCreateRuntimeOfferParams,
  PairingCreateRuntimeOfferResult
} from '../../../shared/runtime-pairing-offer-contract'
import type {
  PairingCreateMobileOfferParams,
  PairingCreateMobileOfferResult
} from '../../../shared/mobile-pairing-offer-contract'
import type {
  PairingListDevicesResult,
  PairingRevokeDeviceResult
} from '../../../shared/remote-runtime/pairing/pairing-device-admin-contract'
import type {
  ExchangePairingTicketParams,
  ExchangePairingTicketResult
} from '../../../shared/remote-runtime/pairing/ticket-exchange-contract'

// Bind key rotation to the authenticated socket so callers can re-key only themselves.
export type DeviceSelfRpcContext = {
  registerDeviceKey(params: RegisterDeviceKeyParams): RegisterDeviceKeyResult
  exchangePairingTicket(params: ExchangePairingTicketParams): ExchangePairingTicketResult
  /** A paired desktop's claimed Orca account; ignored for any other device. */
  declareOrcaAccount(
    account: DeclareOrcaAccountParams['account'],
    clientInstanceId?: DeclareOrcaAccountParams['clientInstanceId']
  ): void
  /** What this connection declared, so desktops sharing one paired row each name their own. */
  orcaAccount(): DeclareOrcaAccountParams['account']
  /** The desktop installation this connection declared, if any. */
  clientInstanceId(): string | undefined
}

export type PairingRpcContext = {
  getEndpoints?(params: PairingGetEndpointsParams): Promise<PairingGetEndpointsResult>
  provisionRelay?(params: PairingProvisionRelayParams): Promise<DeviceCredentialInstalled>
  createOffer?(params: PairingCreateRuntimeOfferParams): PairingCreateRuntimeOfferResult
}

export type MobilePairingOfferRpcContext = {
  create(params: PairingCreateMobileOfferParams): Promise<PairingCreateMobileOfferResult>
}

// Only the host owner's local transport provides pairing administration.
export type PairingAdminRpcContext = {
  create(
    params: PairingCreateOfferParams,
    createdByDeviceId?: string,
    /** The desktop installation whose terminal asked: the phone that pairs is named by it. */
    createdByClientInstanceId?: string
  ): Promise<PairingCreateOfferResult>
  listDevices(): PairingListDevicesResult
  revokeDevice(deviceId: string): PairingRevokeDeviceResult
}

export type RpcEnvelopeMeta = {
  runtimeId: string
}

export type RpcSuccess = {
  id: string
  ok: true
  result: unknown
  streaming?: true
  _meta: RpcEnvelopeMeta
}

export type RpcFailure = {
  id: string
  ok: false
  error: {
    code: string
    message: string
    data?: unknown
  }
  _meta: RpcEnvelopeMeta
}

export type RpcResponse = RpcSuccess | RpcFailure

export type RpcRequest = {
  id: string
  authToken: string
  method: string
  params?: unknown
  orchestrationContractVersion?: number
  orchestrationRequestId?: string
  // Untrusted wire input; only a paired Orca's runtime pairing admits it (orchestration-peer-caller).
  orchestrationPeerRun?: unknown
  compatibilityInvocationId?: string
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
  // Untrusted wire evidence; runtime-source-admission validates it.
  expectedRuntimeSource?: unknown
  // Phone-supplied runtime target; validate at its point of use.
  executionHost?: unknown
  // Untrusted: the binary channel this stream's frames ride (runtime-binary-channel.ts).
  binaryChannel?: unknown
  binaryChannelCapabilities?: unknown
  stream?: boolean
}

export type LegacyCoordinatorAuthorityProof = Readonly<{
  runId: string
  principalId: string | null
  terminalHandle: string
  paneKey: string
  consumerGeneration: number
}>

export type RpcContext = {
  runtime: OrcaRuntimeService
  // Release long-poll handlers immediately when the client disconnects.
  signal?: AbortSignal
  // Cleanup is socket-scoped so sibling sockets sharing a device token survive.
  connectionId?: string
  // Local Electron full-window key ('main' or UUID); absent for phones, paired desktops, agents, and CLI.
  windowKey?: string
  // An unsubscribe cannot retire a registration created after its dispatch began.
  subscriptionRegistrationVersion?: number
  structuredAgentCliSourceEvidence?: StructuredAgentCliSourceEvidence
  // Multiplexed streams need request-scoped cleanup within their shared socket.
  requestId?: string
  // Device-scoped handlers release owned state when that client disconnects.
  clientId?: string
  // Key navigation by revocable device identity, never bearer token or socket id.
  pairedDeviceId?: string
  // Delegated phones use their parent desktop's workspaces.
  pairedDeviceParentId?: string
  // Host-assigned transport identity; absent means the caller could not be established.
  caller?: RpcCallerIdentity
  // Set only by the in-process plugin host: the plugin a call acts for, kept as provenance.
  plugin?: {
    key: string
    name: string
    assertActive?: () => void
    onAgentLaunchPublished?: (surface: AgentLaunchResult) => void
  }
  // Only phones receive truncated payloads; undefined in-process callers remain unclipped.
  clientKind?: 'mobile' | 'runtime'
  /** What the transport proved this caller may do; absent means this host's owner. */
  callerScope?: RpcCallerScope
  // Session-tab streams re-project with .current; other readers use the request-time clientCapabilities.
  capabilitySource?: RuntimeClientCapabilities
  // Trust socket-negotiated capabilities, never destructive request assertions.
  clientCapabilities?: readonly RuntimeCapability[]
  // Capability upgrades mutate only the authenticated socket after exact-key v2 auth.
  updateClientCapabilities?: (capabilities: readonly RuntimeCapability[]) => void
  // Durable mutation acceptance may precede a long-lived waiter's settlement.
  recordMutationReceipt?: (receipt: unknown) => void
  // Only local worker_done can prove its atomic settlement transaction never committed.
  markWorkerDoneMutationEffectFree?: () => void
  // Prompt retries stop once PTY write effects become ambiguous.
  markMutationEffectPossible?: () => void
  // Saves the operation identity an effect will use, so a restart resumes it instead of minting anew.
  checkpointMutationReceipt?: (checkpoint: unknown) => void
  pendingMutationCheckpoint?: unknown
  // Commit operation identity with worker-start so crash recovery can inspect it.
  orchestrationMutation?: {
    callerFingerprint: string
    requestId: string
    method: string
    payloadHash: string
  }
  // A replay with --wait-submit observes its receipt rather than writing again.
  replayedMutationReceipt?: unknown
  // Compare declared Run handles against request attestation.
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
  // Resolved once at dispatch from a session's environment or a paired Orca's pairing; it wins.
  orchestrationCaller?: OrchestrationEntryCaller
  // Only the trusted compatibility router sets this; params cannot bypass Run consumer binding.
  legacyCoordinatorRunId?: string
  legacyCoordinatorAuthority?: LegacyCoordinatorAuthorityProof
  revalidateLegacyCoordinator?: () => string
  orchestrationCompatibilityCallerAuthority?: OrchestrationCompatibilityCallerAuthority
  // Pin authenticated federation identity without exposing its token to handlers or storage.
  authenticatedCallerFingerprint?: string
  pairing?: PairingRpcContext
  mobilePairingOffers?: MobilePairingOfferRpcContext
  // Authenticated phones only: this host's current direct endpoints, so a moved address can be followed.
  pairingDirectEndpoints?: () => Promise<string[]>
  pairingAdmin?: PairingAdminRpcContext
  deviceSelf?: DeviceSelfRpcContext
  // Available only on a desktop relay for its configured servers.
  mobileRelayHosts?: {
    list(
      reader?: RelayPhoneReader
    ): MobileRelayHostsListResult | Promise<MobileRelayHostsListResult>
    worktrees(
      hostId: string,
      reader?: RelayPhoneReader,
      options?: RelayHostWorktreesOptions
    ): Promise<MobileRelayHostWorktreesResult>
    projectCatalogs(onCatalogsChanged?: () => void): Promise<PairedServerCatalog[]>
    pauseProjectCatalogs?(): void
    releaseRowHolds?(connectionId: string): void
  }
  // Authenticated runtime devices see which other desktops share this server.
  peerDesktops?: {
    list(callerClientInstanceId?: string): OrcadPeerDesktopsResult
    /** Tags this socket with the caller's installation until it closes. */
    declare(clientInstanceId: string): void
  }
  // Authenticated runtime devices manage the phones of the installation they name. A claim is enough:
  // the same device can already open a terminal here and revoke any device as this host's owner.
  delegatedMobileDevices?: {
    sync(
      phones: readonly DelegatedPhone[],
      clientInstanceId?: string
    ): DelegatedMobileDeviceSyncResult
  }
  // A desktop-relayed phone row only: a pairing of the phone's own with this host, chained to that row.
  delegatedPhoneServerOffers?: {
    create(params: DelegatedPhoneServerOfferParams): Promise<DelegatedPhoneServerOfferResult>
  }
  // A top-level runtime-paired desktop only: mint phone offers on this host and manage phones it added.
  pairedDesktopMobileOffers?: PairedDesktopMobileOffersRpcContext
  // Binary terminal transport is absent on Unix and non-E2EE WebSocket paths.
  sendBinary?: RpcBinarySender
  // Register only handler-owned stream ids; binary frames arrive outside JSON-RPC.
  registerBinaryStreamHandler?: (
    streamId: number,
    handler: (frame: TerminalStreamFrame) => void
  ) => () => void
  // Why: non-terminal binary protocols own their dedicated authenticated subscription socket.
  registerBinaryMessageHandler?: (
    handler: (bytes: Uint8Array<ArrayBufferLike>) => void
  ) => () => void
}
