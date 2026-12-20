import {
  RelayHttpError,
  requestRelayAssignment,
  type RelayAssignment
} from '../director/relay-http-client'
import type { RelayDrainMessage } from '../control-channel/relay-control-protocol'
import type { RelayControlOrigin } from './relay-control-origin'
import type { RelayOriginPoolOptions } from './relay-origin-pool-options'
import type { RelayOriginRetirement } from './relay-origin-retirement'
import type { RelayRecoveryAuthorization } from './relay-recovery-authorization'
import type { RelayRecoveryEpisode } from './relay-recovery-episode'
import type { RelayReconnectCause, RelayReconnectPacing } from './relay-reconnect-pacing'

export function resolveDirectorDrain(graceMs: number): RelayDrainMessage {
  return { type: 'drain', graceMs, recovery: 'resolve-director' }
}

export async function activateRelayOriginTarget(args: {
  origin: RelayControlOrigin
  assignment: RelayAssignment
  relayJwt: string
  graceMs: number
  createOrigin: (assignment: RelayAssignment, relayJwt: string) => RelayControlOrigin
  origins: Set<RelayControlOrigin>
  setActiveOrigin: (origin: RelayControlOrigin) => void
  setAssignment: (assignment: RelayAssignment) => void
  retirement: RelayOriginRetirement
  pacing: Pick<RelayReconnectPacing, 'degraded'>
  assertCurrent: () => void
}): Promise<void> {
  const target = args.createOrigin(args.assignment, args.relayJwt)
  args.origins.add(target)
  try {
    await target.open({ degraded: args.pacing.degraded })
    args.assertCurrent()
  } catch (error) {
    args.origins.delete(target)
    target.closeNow()
    throw error
  }
  args.setActiveOrigin(target)
  args.setAssignment(args.assignment)
  args.retirement.schedule(args.origin, args.graceMs)
  args.retirement.maybeClose(args.origin)
}

export async function resolveRelayOriginDrainTarget(args: {
  origin: RelayControlOrigin
  message: RelayDrainMessage
  cause: RelayReconnectCause | null
  authorization: RelayRecoveryAuthorization
  pacing: RelayReconnectPacing
  assertCurrent: () => void
  isCurrent: () => boolean
  activeOrigin: () => RelayControlOrigin | null
  drainingOrigins: Set<RelayControlOrigin>
  options: RelayOriginPoolOptions
  recovery: RelayRecoveryEpisode
  relayJwt: () => string | null
  assignment: () => RelayAssignment | null
  deferredAssignment: () => RelayAssignment | null
  setDeferredAssignment: (assignment: RelayAssignment | null) => void
  setActiveOrigin: (origin: RelayControlOrigin) => void
  setAssignment: (assignment: RelayAssignment) => void
  activateTarget: (
    origin: RelayControlOrigin,
    assignment: RelayAssignment,
    relayJwt: string,
    graceMs: number
  ) => Promise<void>
  retryDrain: () => void
  rotation: { schedule: () => void }
}): Promise<void> {
  const origin = args.origin
  const message = args.message
  let answeredCellUrl: string | null = null
  try {
    if (args.cause) {
      args.authorization.beginEpisode()
      // Starts the episode synchronously, before handleDrain returns.
      await args.pacing.waitFirstAttempt(args.pacing.begin(args.cause))
      args.assertCurrent()
    }
    // A failover or rotation rebind (whose 4408 on the old socket started this) restored the
    // control meanwhile; asking the director now would only displace a working control.
    if (args.pacing.closeCaused && origin === args.activeOrigin() && origin.hasLiveControl()) {
      args.drainingOrigins.delete(origin)
      args.options.onStatus('registered')
      args.recovery.succeeded()
      return
    }
    await args.authorization.renewIfStale(() => args.assertCurrent())
    const relayJwt = args.relayJwt()
    if (!relayJwt) {
      throw new Error('relay_authorization_unavailable')
    }
    const preferredRegion = await args.options.resolvePreferredRegion?.().catch(() => undefined)
    args.assertCurrent()
    // Migration targets come from the configured director; the front-door fallback only ever
    // confirms the origin it was asked at (requestRelayAssignment pins it).
    let assignment = await requestRelayAssignment({
      directorUrl: args.options.directorUrl,
      relayToken: relayJwt,
      relayHostId: args.options.relayHostId,
      reconnect: true,
      preferredRegion,
      // Where the director's hostname is unreachable, the front door this host was last handed.
      fallbackOrigin: args.assignment()?.authOrigin ?? args.assignment()?.cellUrl,
      isCurrent: () => args.isCurrent(),
      fetch: args.options.fetch
    })
    args.assertCurrent()
    const deferredAssignment = args.deferredAssignment()
    if (deferredAssignment && deferredAssignment.assignmentEpoch > assignment.assignmentEpoch) {
      assignment = deferredAssignment
    }
    args.setDeferredAssignment(null)
    answeredCellUrl = assignment.cellUrl
    if (assignment.cellUrl === origin.cellUrl) {
      let rebound = false
      try {
        await origin.rebind(relayJwt, assignment)
        rebound = true
      } catch {
        // A restarted cell lost the resume secret; failed rebind must recover with a fresh generation.
        args.pacing.degraded = true
        await args.activateTarget(origin, assignment, relayJwt, message.graceMs)
      }
      if (rebound) {
        args.assertCurrent()
        args.setActiveOrigin(origin)
        args.setAssignment(assignment)
        args.drainingOrigins.delete(origin)
      }
    } else {
      await args.activateTarget(origin, assignment, relayJwt, message.graceMs)
    }
    args.options.onStatus('registered')
    args.recovery.succeeded()
    // The backoff resets at the next episode, and only if this connection proves stable.
    args.pacing.connected()
    args.rotation.schedule()
  } catch (error) {
    if (args.isCurrent() && origin === args.activeOrigin()) {
      // Silent retries hid minutes of Director-503 recovery delays in the 2026-08 incident.
      console.warn(
        '[relay] control recovery attempt failed:',
        error instanceof Error ? error.message : String(error)
      )
      args.recovery.failed(error, args.authorization.noteFailure(error))
      const retryAfterMs = error instanceof RelayHttpError ? (error.retryAfterMs ?? 0) : 0
      args.pacing.scheduleRetry(retryAfterMs, args.retryDrain, answeredCellUrl)
    }
  }
}
