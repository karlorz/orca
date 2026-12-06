import type { DeclareOrcaAccountParams } from '../../../shared/remote-runtime/pairing/paired-desktop-account-contract'
import type {
  DeviceCredentialInstalled,
  PairingGetEndpointsParams,
  PairingGetEndpointsResult,
  PairingProvisionRelayParams
} from '../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { OrchestrationCompatibilityEvidence } from '../../../shared/orchestration/orchestration-compatibility-evidence'
import type {
  RegisterDeviceKeyParams,
  RegisterDeviceKeyResult
} from '../../../shared/remote-runtime/pairing/device-key-registration-contract'
import type {
  PairingCreateOfferParams,
  PairingCreateOfferResult
} from '../../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import type {
  PairingListDevicesResult,
  PairingRevokeDeviceResult
} from '../../../shared/remote-runtime/pairing/pairing-device-admin-contract'
import type {
  ExchangePairingTicketParams,
  ExchangePairingTicketResult
} from '../../../shared/remote-runtime/pairing/ticket-exchange-contract'
import type {
  PairingCreateMobileOfferParams,
  PairingCreateMobileOfferResult
} from '../../../shared/mobile-pairing-offer-contract'
import type {
  PairingCreateRuntimeOfferParams,
  PairingCreateRuntimeOfferResult
} from '../../../shared/runtime-pairing-offer-contract'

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
  // What the stream on that channel would have declared on a socket of its own.
  binaryChannelCapabilities?: unknown
}

export type LegacyCoordinatorAuthorityProof = Readonly<{
  runId: string
  principalId: string | null
  terminalHandle: string
  paneKey: string
  consumerGeneration: number
}>
