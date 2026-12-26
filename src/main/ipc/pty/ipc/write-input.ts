import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { ptyOwnership } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import { interactiveOutputCharsByPty, lastInputAtByPty } from '../delivery/visibility-state'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import { createPtyProviderInputWriter } from './pty-provider-input-writer'

export type PtyWritePayload = {
  id: string
  data: string
  inputKind: TerminalInputKind
  requireWriteSettlement?: true
  /** The startup-dialog card this choice was clicked on; refused unless the screen still reads as it. */
  requireStartupDialog?: string
}
export type PtyViewportClaimPayload = { id: string; cols: number; rows: number }

export function createPtyWriteInput(deps: {
  ptyWindowHolders: PtyWindowHolderRegistry
  runtime?: OrcaRuntimeService
}): {
  writePtyInput: (args: PtyWritePayload) => boolean | Promise<boolean>
  writePtyInputAccepted: (args: PtyWritePayload) => boolean | Promise<boolean>
  isPtyWritePayload: (value: unknown) => value is PtyWritePayload
  isPtyViewportClaimPayload: (value: unknown) => value is PtyViewportClaimPayload
  isHoldingWindowForPty: (event: IpcMainEvent | IpcMainInvokeEvent, ptyId: string) => boolean
  isTrustedPtyWindowEvent: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean
} {
  const { ptyWindowHolders, runtime } = deps

  const sendPtyWriteUnavailable = (id: string): void => {
    const slot = ptyWindowHolders.resolveLiveSlot(id)
    if (!slot || !windowHearsPty(id)) {
      return
    }
    slot.webContents.send('pty:writeUnavailable', { id })
  }

  const noteRendererPtyInput = (args: PtyWritePayload): void => {
    lastInputAtByPty.set(args.id, performance.now())
    interactiveOutputCharsByPty.set(args.id, 0)
    runtime?.terminalRunFacts?.recordInput(args.id, args.inputKind, args.data)
    runtime?.noteRemoteDesktopHostInput(args.id, args.inputKind, args.data)
  }

  const providerWriter = createPtyProviderInputWriter({
    ...(runtime ? { runtime } : {}),
    sendUnavailable: sendPtyWriteUnavailable,
    noteInput: noteRendererPtyInput
  })

  const writeAndObserveInput = (
    provider: Parameters<typeof providerWriter.writePtyProviderInput>[0],
    args: PtyWritePayload,
    verify = false
  ): boolean | Promise<boolean> => {
    const observe = (accepted: boolean): boolean => {
      if (
        accepted &&
        args.inputKind === 'driving' &&
        ptyOwnership.get(args.id) === LOCAL_EXECUTION_HOST_ID
      ) {
        runtime?.observeClaudeTerminalEvidence?.(args.id, {
          kind: 'input',
          data: args.data,
          fromUser: true
        })
      }
      return accepted
    }
    const result = providerWriter.writePtyProviderInput(provider, args, verify)
    return typeof result === 'boolean' ? observe(result) : result.then(observe)
  }

  const isPtyWritePayload = (value: unknown): value is PtyWritePayload =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    (value as { id: string }).id.length > 0 &&
    typeof (value as { data?: unknown }).data === 'string' &&
    (!('requireStartupDialog' in value) ||
      value.requireStartupDialog === undefined ||
      typeof value.requireStartupDialog === 'string')

  const isPtyViewportClaimPayload = (value: unknown): value is PtyViewportClaimPayload =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    (value as { id: string }).id.length > 0 &&
    typeof (value as { cols?: unknown }).cols === 'number' &&
    Number.isFinite((value as { cols: number }).cols) &&
    typeof (value as { rows?: unknown }).rows === 'number' &&
    Number.isFinite((value as { rows: number }).rows) &&
    (value as { cols: number }).cols > 0 &&
    (value as { rows: number }).rows > 0

  const isHoldingWindowForPty = (
    event: IpcMainEvent | IpcMainInvokeEvent,
    ptyId: string
  ): boolean => ptyWindowHolders.isHoldingWindowEvent(event, ptyId)

  const isTrustedPtyWindowEvent = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    ptyWindowHolders.resolveSlotForSender(event.sender) !== null

  const writePtyInput = (args: PtyWritePayload): boolean | Promise<boolean> => {
    const provider = ptyOwnership.has(args.id) ? tryGetProviderForPty(args.id) : undefined
    if (!provider) {
      return false
    }
    try {
      return writeAndObserveInput(provider, args)
    } catch {
      return false
    }
  }

  const writePtyInputSettled = (args: PtyWritePayload): boolean | Promise<boolean> => {
    if (!ptyOwnership.has(args.id)) {
      return false
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider?.hasPty?.(args.id)) {
      return false
    }
    return writeAndObserveInput(provider, args, true)
  }

  const writePtyInputAccepted = (args: PtyWritePayload): boolean | Promise<boolean> => {
    if (args.requireWriteSettlement === true) {
      return writePtyInputSettled(args)
    }
    // Only local ownership can acknowledge delivery; SSH relay writes remain fire-and-forget.
    if (ptyOwnership.get(args.id) !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider?.hasPty?.(args.id)) {
      return false
    }
    try {
      return writeAndObserveInput(provider, args)
    } catch {
      return false
    }
  }

  return {
    writePtyInput,
    writePtyInputAccepted,
    isPtyWritePayload,
    isPtyViewportClaimPayload,
    isHoldingWindowForPty,
    isTrustedPtyWindowEvent
  }
}
