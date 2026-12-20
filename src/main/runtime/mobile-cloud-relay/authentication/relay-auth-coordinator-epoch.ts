import type { RelayHostCloseReason } from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import type { RelayAccessTokenRefresh } from '../session-lifecycle/relay-session-broker-contract'
import { shouldRetryRelayConnectionError } from '../director/relay-http-client'
import * as relayReadiness from './relay-readiness'
import type { RelayRetrySchedule, RelaySuspendGate } from './relay-retry-schedule'
import type { RelayLingerTimer } from './relay-linger-timer'
import type { CoordinatedRelayBroker } from './relay-coordinated-broker'
import * as relayIdentity from './relay-auth-identity'
import type { RelayAuthCoordinatorOptions, BrokerOwnership } from './relay-auth-coordinator-types'
import type * as RelayStatus from '../../../../shared/remote-runtime/relay/mobile-relay-status'

export type RelayAuthEpochHost = {
  stopped: boolean
  authEpoch: number
  forceRefreshContext: boolean
  setForceRefreshContext: (value: boolean) => void
  ownership: BrokerOwnership | null
  setOwnership: (ownership: BrokerOwnership | null) => void
  unavailable: Omit<relayReadiness.RelayUnavailable, 'retryAt'>
  setUnavailable: (unavailable: Omit<relayReadiness.RelayUnavailable, 'retryAt'>) => void
  pendingOwnerships: Set<BrokerOwnership>
  options: RelayAuthCoordinatorOptions
  linger: RelayLingerTimer
  retry: RelayRetrySchedule
  readinessWaiters: { hasWaiters: () => boolean }
  suspendGate: RelaySuspendGate
  activeReconcileEpoch: number | null
  setActiveReconcileEpoch: (epoch: number | null) => void
  isEpochCurrent: (epoch: number) => boolean
  invalidateOwnership: (hostCloseReason?: RelayHostCloseReason) => void
  publish: (status: RelayStatus.MobileRelayStatus) => void
  beginReconcile: (resetRetry: boolean, expectedIdentityKey?: string, background?: boolean) => void
}

export async function refreshRelayAccessToken(
  host: Pick<RelayAuthEpochHost, 'stopped' | 'options' | 'isEpochCurrent' | 'authEpoch'>,
  ownership: { valid: boolean },
  expectedIdentityKey: string,
  authOrigin?: string
): Promise<RelayAccessTokenRefresh> {
  if (!ownership.valid || host.stopped) {
    return { accessToken: null }
  }
  const epoch = host.authEpoch
  const context = await host.options.readContext(
    authOrigin ? { authOrigin, forceRefresh: true } : { forceRefresh: true }
  )
  if (!ownership.valid || !host.isEpochCurrent(epoch)) {
    return { accessToken: null }
  }
  if (
    !context?.relayEntitled ||
    relayIdentity.relayIdentityKey(context.identity) !== expectedIdentityKey
  ) {
    return { accessToken: null, hostCloseReason: relayIdentity.authLossCloseReason(context) }
  }
  return { accessToken: context.accessToken }
}

export function scheduleRelayLinger(
  host: Pick<
    RelayAuthEpochHost,
    'linger' | 'options' | 'ownership' | 'invalidateOwnership' | 'publish'
  >,
  context: relayIdentity.RelayAuthContext,
  ownership: BrokerOwnership
): void {
  host.linger.arm(host.options.lingerMs ?? 10 * 60_000, () => {
    if (
      host.ownership === ownership &&
      ownership.valid &&
      !(host.options.hasDemand?.(context) ?? true)
    ) {
      host.invalidateOwnership()
      host.publish('standby')
    }
  })
}

export async function reconcileRelayAuthEpoch(
  host: RelayAuthEpochHost,
  epoch: number,
  expectedIdentityKey: string | undefined,
  background: boolean
): Promise<void> {
  host.setActiveReconcileEpoch(epoch)
  let retryIdentityKey: string | undefined
  try {
    const context = await host.options.readContext(
      host.forceRefreshContext ? { forceRefresh: true } : undefined
    )
    if (!host.isEpochCurrent(epoch)) {
      return
    }
    if (!context || !context.relayEntitled) {
      host.setForceRefreshContext(false)
      host.linger.cancel()
      host.retry.reset()
      host.invalidateOwnership(relayIdentity.authLossCloseReason(context))
      host.setUnavailable({ reason: context ? 'not_entitled' : 'signed_out' })
      host.publish('offline')
      return
    }
    const nextIdentityKey = relayIdentity.relayIdentityKey(context.identity)
    if (expectedIdentityKey && nextIdentityKey !== expectedIdentityKey) {
      host.setForceRefreshContext(false)
      host.retry.reset()
      host.setUnavailable({ reason: 'identity_changed' })
      host.publish('offline')
      return
    }
    // A connect still in flight at a mint deadline must not report an earlier sign-out.
    host.setUnavailable(relayReadiness.relayUnavailableAfterEntitledRead(host.unavailable))
    if (!(host.options.hasDemand?.(context) ?? true)) {
      host.setForceRefreshContext(false)
      host.retry.reset()
      if (host.ownership?.valid && host.ownership.identityKey !== nextIdentityKey) {
        host.linger.cancel()
        host.invalidateOwnership()
      } else if (host.ownership?.valid) {
        scheduleRelayLinger(host, context, host.ownership)
      }
      host.publish('standby')
      return
    }
    host.linger.cancel()
    const kept =
      host.ownership?.valid && host.ownership.identityKey === nextIdentityKey
        ? host.ownership.broker
        : null
    // A trusted pool retry keeps its broker, as ensureLive does: a rebuild loses its close cause.
    if (kept?.isRecovering?.()) {
      host.setForceRefreshContext(false)
      host.retry.reset()
      return
    }
    if (kept && (kept.isLive?.() ?? true)) {
      host.setForceRefreshContext(false)
      host.retry.reset()
      host.setUnavailable({ reason: 'control_not_active' })
      host.publish('registered')
      return
    }
    retryIdentityKey = nextIdentityKey
    host.invalidateOwnership()
    host.publish('connecting')
    const ownership: BrokerOwnership = {
      identityKey: nextIdentityKey,
      broker: null,
      valid: true
    }
    host.pendingOwnerships.add(ownership)
    const isCurrent = (): boolean =>
      ownership.valid &&
      !host.stopped &&
      (ownership.broker ? host.ownership === ownership : host.isEpochCurrent(epoch))
    let broker: CoordinatedRelayBroker
    try {
      broker = await host.options.openBroker({
        context,
        isCurrent,
        refreshAccessToken: (authOrigin?: string) =>
          refreshRelayAccessToken(host, ownership, nextIdentityKey, authOrigin)
      })
    } finally {
      host.pendingOwnerships.delete(ownership)
    }
    ownership.broker = broker
    if (!host.isEpochCurrent(epoch) || !ownership.valid) {
      broker.closeNow()
      return
    }
    host.setOwnership(ownership)
    host.retry.reset()
    host.setForceRefreshContext(false)
    host.setUnavailable({ reason: 'control_not_active' })
    host.publish('registered')
  } catch (error) {
    if (!host.isEpochCurrent(epoch)) {
      return
    }
    const floorMs = relayReadiness.relayRetryFloorMs(error, host.retry.attempts)
    const hasWaiters = () => host.readinessWaiters.hasWaiters()
    const fg = !background || hasWaiters()
    if (!fg && host.suspendGate.deferErrorIfSuspended(floorMs, retryIdentityKey)) {
      return
    }
    const msg = error instanceof Error ? error.message : String(error)
    console.warn('[relay] broker reconcile failed:', msg)
    host.setUnavailable(relayReadiness.relayUnavailableFor(error))
    host.publish('offline')
    if (shouldRetryRelayConnectionError(error)) {
      const current = () => host.isEpochCurrent(epoch)
      const retry = () => host.beginReconcile(false, retryIdentityKey, !hasWaiters())
      host.suspendGate.scheduleRetry(floorMs, current, retry, hasWaiters, retryIdentityKey)
    } else {
      host.setForceRefreshContext(false)
    }
  } finally {
    if (host.activeReconcileEpoch === epoch) {
      host.setActiveReconcileEpoch(null)
    }
  }
}
