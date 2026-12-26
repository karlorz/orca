import { classifyGcTerminalIdle } from '../../../../../shared/worktree-gc-terminal-idle'
import type { TerminalSurfaceCloseCapture } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'

export type TerminalGcCloseStopOptions = {
  expectedIncarnationId?: string
  gcIdleTermMin?: number
  gcCoordHandle?: string
  originalPresentation?: TerminalSurfaceCloseCapture
  /** Rechecked immediately before the serialized stop. Missing/false leaves the PTY running. */
  wanted?: () => boolean
}

export function capturePtyIncarnationIds(
  ptysById: { get(id: string): { incarnationId?: string | null } | undefined },
  ptyIds: readonly string[]
): Map<string, string> {
  const captured = new Map<string, string>()
  for (const ptyId of ptyIds) {
    const incarnationId = ptysById.get(ptyId)?.incarnationId
    if (incarnationId) {
      captured.set(ptyId, incarnationId)
    }
  }
  return captured
}

export function gcCloseAfterAwaitVerdict(input: {
  expectedIncarnationId?: string
  liveIncarnationId?: string | null
  lastOutputAt?: number | null
  tail?: string
  nowMs: number
  gcIdleTermMin?: number
  isCoord: boolean
}): { ok: true } | { ok: false; why: string } {
  if (input.expectedIncarnationId) {
    if (!input.liveIncarnationId) {
      return { ok: false, why: 'incarnation-unverifiable' }
    }
    if (input.liveIncarnationId !== input.expectedIncarnationId) {
      return { ok: false, why: 'incarnation-changed' }
    }
  }
  if (input.gcIdleTermMin === undefined) {
    return { ok: true }
  }
  const idle = classifyGcTerminalIdle({
    lastOutputAt: input.lastOutputAt ?? null,
    tail: input.tail ?? '',
    nowMs: input.nowMs,
    idleTermMin: input.gcIdleTermMin,
    isCoord: input.isCoord
  })
  if (idle.action !== 'close') {
    return { ok: false, why: idle.why }
  }
  return { ok: true }
}

export function gcCloseRefuseError(why: string, gcIdleTermMin: number | undefined): Error {
  return new Error(
    gcIdleTermMin === undefined ? 'terminal_handle_stale' : `gc_close_refused:${why}`
  )
}

export type GcCloseStopHost<Incarnation extends string | null | undefined = string> = {
  ptysById: {
    get(id: string): { incarnationId?: string | null; lastOutputAt?: number | null } | undefined
  }
  stopExplicitlyClosedTabPtys(
    ptyIds: readonly string[],
    addressedPtyId: string,
    capturedIncarnations?: ReadonlyMap<string, Incarnation>
  ): Promise<{ stopped: boolean }>
}

export async function finishGuardedPtyStop<Incarnation extends string | null | undefined>(
  host: GcCloseStopHost<Incarnation>,
  handle: string,
  ptyIds: readonly string[],
  addressedPtyId: string,
  capturedIncarnations?: ReadonlyMap<string, Incarnation>,
  options?: TerminalGcCloseStopOptions
): Promise<{ stopped: boolean }> {
  if (capturedIncarnations) {
    for (const ptyId of ptyIds) {
      const liveIncarnationId = host.ptysById.get(ptyId)?.incarnationId
      const capturedIncarnationId = capturedIncarnations.get(ptyId)
      if (liveIncarnationId && capturedIncarnationId === undefined) {
        throw gcCloseRefuseError('incarnation-unverifiable', options?.gcIdleTermMin)
      }
      if (capturedIncarnationId !== undefined) {
        if (!liveIncarnationId) {
          throw gcCloseRefuseError('incarnation-unverifiable', options?.gcIdleTermMin)
        }
        if (liveIncarnationId !== capturedIncarnationId) {
          throw gcCloseRefuseError('incarnation-changed', options?.gcIdleTermMin)
        }
      }
    }
  }
  const live = host.ptysById.get(addressedPtyId)
  const verdict = gcCloseAfterAwaitVerdict({
    expectedIncarnationId:
      options?.expectedIncarnationId ?? capturedIncarnations?.get(addressedPtyId) ?? undefined,
    liveIncarnationId: live?.incarnationId,
    lastOutputAt: live?.lastOutputAt,
    nowMs: Date.now(),
    gcIdleTermMin: options?.gcIdleTermMin,
    isCoord: Boolean(options?.gcCoordHandle && handle === options.gcCoordHandle)
  })
  if (!verdict.ok) {
    throw gcCloseRefuseError(verdict.why, options?.gcIdleTermMin)
  }
  if (options?.wanted && !options.wanted()) {
    throw new Error('automation_run_terminal_unwanted')
  }
  const stop = await host.stopExplicitlyClosedTabPtys(ptyIds, addressedPtyId, capturedIncarnations)
  if (
    options?.expectedIncarnationId &&
    host.ptysById.get(addressedPtyId)?.incarnationId !== options.expectedIncarnationId
  ) {
    throw new Error('terminal_handle_stale')
  }
  return stop
}
