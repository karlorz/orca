import {
  RELAY_HOST_CLOSE_REASON,
  type RelayHostCloseReason
} from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import { relayStatusCellUrl } from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type * as RelayStatus from '../../../../shared/remote-runtime/relay/mobile-relay-status'

import * as relayReadiness from './relay-readiness'
import { RelayRetrySchedule, RelaySuspendGate } from './relay-retry-schedule'
import { RelayLingerTimer } from './relay-linger-timer'
import type { CoordinatedRelayBroker, RelayReadiness } from './relay-coordinated-broker'
import type { BrokerOwnership, RelayAuthCoordinatorOptions } from './relay-auth-coordinator-types'
import { reconcileRelayAuthEpoch, type RelayAuthEpochHost } from './relay-auth-coordinator-epoch'

export class RelayAuthCoordinator {
  private authEpoch = 0
  private ownership: BrokerOwnership | null = null
  private readonly pendingOwnerships = new Set<BrokerOwnership>()
  private latestReconcile: Promise<void> = Promise.resolve()
  private readonly linger = new RelayLingerTimer()
  private readonly retry: RelayRetrySchedule
  private unavailable: Omit<relayReadiness.RelayUnavailable, 'retryAt'> = {
    reason: 'control_not_active'
  }
  private readonly readinessWaiters = new relayReadiness.RelayReadinessWaiters()
  private activeReconcileEpoch: number | null = null
  private readonly suspendGate: RelaySuspendGate
  private stopped = false
  // 4401 remint: rotate the cloud session until this recovery lands a broker (or is abandoned).
  private forceRefreshContext = false

  constructor(private readonly options: RelayAuthCoordinatorOptions) {
    this.retry = new RelayRetrySchedule(options.random)
    this.suspendGate = new RelaySuspendGate(this.retry, {
      canResume: () => !this.isBusyReconciling(),
      getActiveBroker: () => this.getActiveBroker(),
      onWakeReconcile: (identityKey) => this.beginReconcile(true, identityKey, true)
    })
  }

  private isBusyReconciling(): boolean {
    return (
      this.stopped ||
      this.pendingOwnerships.size > 0 ||
      this.activeReconcileEpoch === this.authEpoch
    )
  }

  reconcile(background = false): void {
    if (!background) {
      this.suspendGate.clear()
    }
    if (!this.suspendGate.deferIfSuspended(background)) {
      this.beginReconcile(true, undefined, background)
    }
  }

  reconcileAfterBadOuterCredential(): void {
    this.fenceAndCloseNow()
    this.forceRefreshContext = true
    this.beginReconcile(true)
  }

  private beginReconcile(
    resetRetry: boolean,
    expectedIdentityKey?: string,
    background = false
  ): void {
    if (this.stopped) {
      return
    }
    this.retry.cancel()
    if (resetRetry) {
      this.retry.reset()
    }
    const epoch = ++this.authEpoch
    this.invalidatePendingOwnerships()
    this.latestReconcile = this.reconcileEpoch(epoch, expectedIdentityKey, background)
  }

  // Name only auth loss to phones; quit/relaunch fences retain abrupt, cause-free closure.
  fenceAndCloseNow(hostCloseReason?: RelayHostCloseReason): void {
    ++this.authEpoch
    this.suspendGate.clear()
    this.linger.cancel()
    this.retry.cancel()
    this.retry.reset()
    this.invalidatePendingOwnerships()
    this.invalidateOwnership(hostCloseReason)
    this.unavailable = {
      reason:
        hostCloseReason === RELAY_HOST_CLOSE_REASON.SIGNED_OUT ? 'signed_out' : 'control_not_active'
    }
    this.readinessWaiters.releaseAll()
    this.publish('offline')
  }

  // Derive the cell from ownership so coordinator republishes cannot blank the broker's announced cell.
  private publish(status: RelayStatus.MobileRelayStatus): void {
    this.options.onStatus(
      status,
      relayStatusCellUrl(status, this.ownership?.broker?.endpoint?.cellUrl),
      status === 'offline' || status === 'connecting' ? this.unavailable.clockOffsetMs : undefined
    )
  }

  getActiveBroker(): CoordinatedRelayBroker | null {
    return this.ownership?.valid ? this.ownership.broker : null
  }

  // Valid ownership can outlive control death; unknown liveness remains usable.
  getLiveBroker(): CoordinatedRelayBroker | null {
    const broker = this.getActiveBroker()
    return broker && (broker.isLive?.() ?? true) ? broker : null
  }

  // Revive untimed failures without disturbing live brokers, scheduled retries or in-flight opens.
  // A recovering pool retries against the director alone; a rebuild would add an API round trip.
  ensureLive(): void {
    const broker = this.getActiveBroker()
    const alive = Boolean(broker && ((broker.isLive?.() ?? true) || broker.isRecovering?.()))
    const busy = this.isBusyReconciling() || this.retry.pending || alive
    if (!busy && !this.suspendGate.shouldDeferEnsureLive()) {
      this.beginReconcile(false, undefined, true)
    }
  }

  readiness(): RelayReadiness {
    const broker = this.getLiveBroker()
    // A broker whose control dropped knows the real cause (e.g. its close code); prefer it.
    const controlFailure = this.getActiveBroker()?.controlRecovery?.controlFailure
    const unavailable = controlFailure ? { reason: controlFailure } : this.unavailable
    return broker
      ? { ready: true, broker }
      : { ready: false, ...unavailable, retryAt: this.retry.retryAt }
  }

  async waitForLiveBroker(): Promise<CoordinatedRelayBroker | null> {
    let pending: Promise<void> | null = null
    while (!this.stopped && !this.getLiveBroker() && pending !== this.latestReconcile) {
      pending = this.latestReconcile
      await pending
    }
    return this.stopped ? null : this.getLiveBroker()
  }

  // Wait through scheduled cold-start recovery when budget permits; fences release immediately.
  // throughRecovery: false answers at once while a live broker's control is reconnecting.
  async waitForReadiness(waitMs: number, throughRecovery = true): Promise<RelayReadiness> {
    await this.readinessWaiters.waitForReady(waitMs, throughRecovery, {
      isDone: () => this.stopped || Boolean(this.getLiveBroker()),
      latestReconcile: () => this.latestReconcile,
      controlRecovery: () => this.getActiveBroker()?.controlRecovery,
      retryAt: () => this.retry.retryAt,
      retrySettled: () => this.retry.settled()
    })
    return this.readiness()
  }

  stop(): void {
    this.stopped = true
    this.suspendGate.stop()
    this.fenceAndCloseNow()
  }

  private epochHost(): RelayAuthEpochHost {
    const stopped = () => this.stopped
    const authEpoch = () => this.authEpoch
    const forceRefreshContext = () => this.forceRefreshContext
    const ownership = () => this.ownership
    const unavailable = () => this.unavailable
    const activeReconcileEpoch = () => this.activeReconcileEpoch
    return {
      get stopped() {
        return stopped()
      },
      get authEpoch() {
        return authEpoch()
      },
      get forceRefreshContext() {
        return forceRefreshContext()
      },
      setForceRefreshContext: (value) => {
        this.forceRefreshContext = value
      },
      get ownership() {
        return ownership()
      },
      setOwnership: (next) => {
        this.ownership = next
      },
      get unavailable() {
        return unavailable()
      },
      setUnavailable: (next) => {
        this.unavailable = next
      },
      pendingOwnerships: this.pendingOwnerships,
      options: this.options,
      linger: this.linger,
      retry: this.retry,
      readinessWaiters: this.readinessWaiters,
      suspendGate: this.suspendGate,
      get activeReconcileEpoch() {
        return activeReconcileEpoch()
      },
      setActiveReconcileEpoch: (epoch) => {
        this.activeReconcileEpoch = epoch
      },
      isEpochCurrent: (epoch) => this.isEpochCurrent(epoch),
      invalidateOwnership: (hostCloseReason) => this.invalidateOwnership(hostCloseReason),
      publish: (status) => this.publish(status),
      beginReconcile: (resetRetry, expectedIdentityKey, background) =>
        this.beginReconcile(resetRetry, expectedIdentityKey, background)
    }
  }

  private async reconcileEpoch(
    epoch: number,
    expectedIdentityKey?: string,
    background = false
  ): Promise<void> {
    await reconcileRelayAuthEpoch(this.epochHost(), epoch, expectedIdentityKey, background)
  }

  private invalidateOwnership(hostCloseReason?: RelayHostCloseReason): void {
    const ownership = this.ownership
    this.ownership = null
    if (ownership) {
      ownership.valid = false
      ownership.broker?.closeNow(hostCloseReason)
    }
  }

  private invalidatePendingOwnerships(): void {
    for (const ownership of this.pendingOwnerships) {
      ownership.valid = false
    }
    this.pendingOwnerships.clear()
  }

  private isEpochCurrent(epoch: number): boolean {
    return !this.stopped && this.authEpoch === epoch
  }
}
