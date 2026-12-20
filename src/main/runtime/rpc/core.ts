import type { ZodType } from 'zod'
import type { RpcMethodPermission } from './callers/rpc-method-permission'
import type { RpcMethodShare } from '../../../shared/bots/bot-share-rpc-methods'
import type { OrcadFeatureRequirement } from './startup/orcad-readiness'
import {
  runsOrchestrationAccessCheck,
  type OrchestrationMethodAccessDeclaration
} from './methods/orchestration/access/orchestration-method-access'
import type { RpcContext } from './rpc-context'

export type {
  DeviceSelfRpcContext,
  PairingRpcContext,
  MobilePairingOfferRpcContext,
  PairingAdminRpcContext,
  RpcEnvelopeMeta,
  RpcSuccess,
  RpcFailure,
  RpcResponse,
  RpcRequest,
  LegacyCoordinatorAuthorityProof,
  RpcContext
} from './rpc-context'

// No schema means no params; the handler must not read its first argument.
type RpcParsedParams<TSchema extends ZodType | null> = TSchema extends ZodType
  ? TSchema['_output']
  : void

// Preserve literal name, schema and result types until the registry boundary.
export type RpcTypedMethod<TName extends string, TSchema extends ZodType | null, TResult> = {
  readonly name: TName
  // Every new method must explicitly choose caller permissions.
  readonly permission: RpcMethodPermission
  // And whether a shared agent's teammate may call it, and under which check.
  readonly share: RpcMethodShare
  readonly params: TSchema
  // Startup phases this method needs; the dispatcher waits for them, bounded (orcad only).
  readonly requires?: OrcadFeatureRequirement<RpcParsedParams<TSchema>>
  /** Set only by defineLayoutWriteMethod. */
  readonly answersLayoutWrite?: true
  readonly handler: (params: RpcParsedParams<TSchema>, ctx: RpcContext) => TResult
}

export { notShared, sharedByBot } from './callers/rpc-method-share-decisions'

export function defineMethod<TName extends string, TSchema extends ZodType | null, TResult>(
  spec: RpcTypedMethod<TName, TSchema, TResult>
): RpcTypedMethod<TName, TSchema, TResult> {
  return spec
}

// Emit callbacks have no result position for inference; emitted values remain unknown.
export type RpcTypedStreamingMethod<TName extends string, TSchema extends ZodType | null> = {
  readonly name: TName
  readonly permission: RpcMethodPermission
  readonly share: RpcMethodShare
  readonly params: TSchema
  readonly requires?: OrcadFeatureRequirement<RpcParsedParams<TSchema>>
  readonly stream: true
  readonly handler: (
    params: RpcParsedParams<TSchema>,
    ctx: RpcContext,
    emit: (result: unknown) => void
  ) => Promise<void>
}

export function defineStreamingMethod<TName extends string, TSchema extends ZodType | null>(
  spec: Omit<RpcTypedStreamingMethod<TName, TSchema>, 'stream'>
): RpcTypedStreamingMethod<TName, TSchema> {
  return { ...spec, stream: true }
}

type RpcMethodBase<P> = {
  readonly name: string
  readonly permission: RpcMethodPermission
  readonly share: RpcMethodShare
  readonly params: ZodType | null
  readonly requires?: OrcadFeatureRequirement<P>
  // Set only by defineOrchestrationMethod, whose checked handler the registry requires.
  readonly orchestrationAccess?: OrchestrationMethodAccessDeclaration
}

type RpcMethodWithParams<P> = RpcMethodBase<P> & {
  readonly answersLayoutWrite?: true
  readonly handler: (params: P, ctx: RpcContext) => unknown
}

type RpcStreamingMethodWithParams<P> = RpcMethodBase<P> & {
  readonly stream: true
  readonly handler: (params: P, ctx: RpcContext, emit: (result: unknown) => void) => Promise<void>
}

// never makes declarations supertypes of parsed handlers until registry erasure.
export type RpcMethodDeclaration = RpcMethodWithParams<never>
export type RpcAnyMethodDeclaration = RpcMethodDeclaration | RpcStreamingMethodWithParams<never>

// The erased registry accepts unknown; the dispatcher always parses before invoking handlers.
export type RpcMethod = RpcMethodWithParams<unknown>
export type RpcStreamingMethod = RpcStreamingMethodWithParams<unknown>
type RpcAnyMethod = RpcMethod | RpcStreamingMethod

// Erasure drops params types while preserving one-shot versus streaming dispatch.
export function eraseRpcMethods(methods: readonly RpcMethodDeclaration[]): readonly RpcMethod[]
export function eraseRpcMethods(
  methods: readonly RpcStreamingMethodWithParams<never>[]
): readonly RpcStreamingMethod[]
export function eraseRpcMethods(
  methods: readonly RpcAnyMethodDeclaration[]
): readonly RpcAnyMethod[]
// Erase once after contravariance blocks assignment; handlers still receive dispatcher-parsed input.
export function eraseRpcMethods(
  methods: readonly RpcAnyMethodDeclaration[]
): readonly RpcAnyMethod[] {
  return methods as readonly RpcAnyMethod[]
}

// Unsubscribes that must not retire a registration created after their dispatch began.
export const isRegistrationFencedUnsubscribe = (method: string): boolean =>
  method === 'terminal.unsubscribe' || method === 'session.tabs.unsubscribe'

export const isStreamingMethod = (method: RpcAnyMethod): method is RpcStreamingMethod =>
  'stream' in method && method.stream === true

export type RpcRegistry = ReadonlyMap<string, RpcAnyMethod>

export function buildRegistry(methods: readonly RpcAnyMethodDeclaration[]): RpcRegistry {
  const registry = new Map<string, RpcAnyMethod>()
  for (const method of eraseRpcMethods(methods)) {
    if (registry.has(method.name)) {
      throw new Error(`duplicate_rpc_method:${method.name}`)
    }
    // No orchestration method exists without its access check.
    if (method.name.startsWith('orchestration.') && !runsOrchestrationAccessCheck(method)) {
      throw new Error(`orchestration_method_without_access:${method.name}`)
    }
    registry.set(method.name, method)
  }
  return registry
}

export { formatZodError, InvalidArgumentError } from './rpc-argument-errors'
