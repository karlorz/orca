import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'

/** How an explicit close's stop of its addressed PTY ended. */
export type ExplicitCloseStop = { stopped: boolean }

/** Incarnation each PTY id named when the close was asked; undefined means it had no record yet. */
export type OwedPtyIncarnations = ReadonlyMap<string, PtyIncarnationId | null | undefined>

export const NO_STOP: ExplicitCloseStop = { stopped: false }

// Unknown to known is the same process registering its incarnation, as registration treats it.
export function isSuccessor(
  expected: PtyIncarnationId | null | undefined,
  current: PtyIncarnationId | null | undefined
): boolean {
  return expected != null && current != null && current !== expected
}

export function captureOwedPtyStops(
  ptyIds: Iterable<string>,
  incarnationOf: (ptyId: string) => PtyIncarnationId | null | undefined
): OwedPtyIncarnations {
  return new Map([...ptyIds].map((ptyId) => [ptyId, incarnationOf(ptyId)]))
}

export function closeWindowTabStoppedByMain(
  notifier:
    | {
        closeTerminalTab?: (
          tabId: string,
          worktreeId: string,
          options: { localPtyTeardownOwnedExternally: true }
        ) => Promise<void> | undefined
      }
    | null
    | undefined,
  tabId: string,
  worktreeId: string
): Promise<void> {
  return (
    notifier?.closeTerminalTab?.(tabId, worktreeId, {
      localPtyTeardownOwnedExternally: true
    }) ?? Promise.resolve()
  )
}

export function describeExplicitTerminalClose(
  handle: string,
  tabId: string,
  ptyId: string | null,
  stop: ExplicitCloseStop,
  getPtyLivenessVerdict: (ptyId: string) => PtyLivenessVerdict | null | undefined
): RuntimeTerminalClose {
  const close: RuntimeTerminalClose = { handle, tabId, ptyKilled: stop.stopped }
  if (stop.stopped || !ptyId) {
    return close
  }
  const verdict = getPtyLivenessVerdict(ptyId)
  if (verdict?.status === 'unverifiable') {
    return { ...close, ptyStopVerdict: 'unverifiable', ptyStopReason: verdict.reason }
  }
  if (verdict?.status === 'live') {
    return { ...close, ptyStopVerdict: 'live' }
  }
  return close
}
