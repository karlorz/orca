import { isTerminalInputPaused } from '../../../runtime/terminal/input/terminal-input-admission'
import { isAutomationRunTerminalClosing } from '../../../automations/terminal-retirement/automation-run-terminal-closing'
import {
  releaseAutomationRunTerminalInput,
  reserveAutomationRunTerminalInput
} from '../../../automations/terminal-retirement/automation-run-terminal-input-reservation'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { isPtyWriteUnavailableError } from '../../../providers/pty/write-unavailable-error'
import {
  isTerminalInputTooLargeWithDeferredMeasurement,
  iterateTerminalInputChunks
} from '../../../../shared/terminal/input/terminal-input'
import {
  isSettledWrite,
  type WriteSettlement
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import type { PtyWritePayload } from './write-input'

export function createPtyProviderInputWriter(deps: {
  runtime?: OrcaRuntimeService
  sendUnavailable: (id: string) => void
  noteInput: (args: PtyWritePayload) => void
}): {
  writePtyProviderInput: (
    provider: IPtyProvider,
    args: PtyWritePayload,
    verify?: boolean
  ) => boolean | Promise<boolean>
} {
  const { runtime } = deps

  const reportUnavailablePtyWrite = (id: string, error: unknown): void => {
    if (isPtyWriteUnavailableError(error)) {
      deps.sendUnavailable(id)
    }
  }

  const writePtyProviderInputWithinLimit = (
    provider: IPtyProvider,
    args: PtyWritePayload,
    verify = false
  ): boolean | Promise<boolean> => {
    const { id, data } = args
    if (runtime && isTerminalInputPaused(runtime, id, 'desktop')) {
      return false
    }
    if (isAutomationRunTerminalClosing(id)) {
      deps.sendUnavailable(id)
      return false
    }
    if (
      args.requireStartupDialog !== undefined &&
      !runtime?.claimStartupDialogChoice(id, args.requireStartupDialog)
    ) {
      return false
    }
    reserveAutomationRunTerminalInput(id)
    let released = false
    let noted = false
    const noteOnce = (): void => {
      if (!noted) {
        noted = true
        deps.noteInput(args)
      }
    }
    const releaseOnce = (): void => {
      if (!released) {
        released = true
        releaseAutomationRunTerminalInput(id)
      }
    }
    const settle = (accepted: boolean | Promise<boolean>): boolean | Promise<boolean> => {
      const finish = (ok: boolean): boolean => {
        if (ok) {
          noteOnce()
        }
        releaseOnce()
        return ok
      }
      return typeof accepted === 'boolean'
        ? finish(accepted)
        : accepted.then(finish, (error: unknown) => {
            releaseOnce()
            return Promise.reject(error)
          })
    }
    try {
      const chunks = iterateTerminalInputChunks(data)
      const first = chunks.next()
      if (first.done) {
        return settle(writeChunk(provider, id, data, verify))
      }
      const second = chunks.next()
      if (second.done) {
        return settle(writeChunk(provider, id, first.value, verify))
      }
      return settle(
        writePtyProviderInputChunks(
          provider,
          id,
          chunks,
          first.value,
          second.value,
          verify,
          noteOnce
        )
      )
    } catch (error) {
      releaseOnce()
      return failedWrite(id, error, verify)
    }
  }

  const acceptedSettlement = (id: string, settlement: WriteSettlement): boolean => {
    if (settlement.outcome === 'unverifiable') {
      // A lost acknowledgment must not trigger a fallback write of the same bytes.
      throw new Error(`PTY write acknowledgment unavailable: ${settlement.reason}`)
    }
    if (settlement.outcome === 'refused' && settlement.reason === 'endpoint_awaiting_recovery') {
      // Settlement reports what a plain write would have thrown; the pane still needs to remount.
      deps.sendUnavailable(id)
    }
    return settlement.outcome === 'accepted'
  }

  const writeChunk = (
    provider: IPtyProvider,
    id: string,
    data: string,
    verify: boolean
  ): boolean | Promise<boolean> => {
    if (!verify) {
      return provider.write(id, data) !== false
    }
    const settlement = provider.writeWithSettlement(id, data)
    return isSettledWrite(settlement)
      ? acceptedSettlement(id, settlement)
      : settlement.then((settled) => acceptedSettlement(id, settled))
  }

  const failedWrite = (id: string, error: unknown, verify: boolean): false => {
    reportUnavailablePtyWrite(id, error)
    if (verify && !isPtyWriteUnavailableError(error)) {
      throw error
    }
    return false
  }

  const writePtyProviderInput = (
    provider: IPtyProvider,
    args: PtyWritePayload,
    verify = false
  ): boolean | Promise<boolean> => {
    const { id, data } = args
    reserveAutomationRunTerminalInput(id)
    let released = false
    const releaseOnce = (): void => {
      if (!released) {
        released = true
        releaseAutomationRunTerminalInput(id)
      }
    }
    try {
      const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(data)
      if (typeof tooLarge === 'boolean') {
        const result = tooLarge ? false : writePtyProviderInputWithinLimit(provider, args, verify)
        if (typeof result === 'boolean') {
          releaseOnce()
          return result
        }
        return result.then(
          (ok) => {
            releaseOnce()
            return ok
          },
          (error: unknown) => {
            releaseOnce()
            return failedWrite(id, error, verify)
          }
        )
      }
      return tooLarge
        .then((result) => {
          if (result) {
            return false
          }
          return writePtyProviderInputWithinLimit(provider, args, verify)
        })
        .then(
          (ok) => {
            releaseOnce()
            return ok
          },
          (error: unknown) => {
            releaseOnce()
            return failedWrite(id, error, verify)
          }
        )
    } catch (error) {
      releaseOnce()
      return failedWrite(id, error, verify)
    }
  }

  const writePtyProviderInputChunks = async (
    provider: IPtyProvider,
    id: string,
    chunks: Iterator<string>,
    firstChunk: string,
    secondChunk: string,
    verify: boolean,
    onPrefixAccepted: () => void
  ): Promise<boolean> => {
    try {
      let chunk: IteratorResult<string> = { done: false, value: firstChunk }
      let nextChunk: IteratorResult<string> = { done: false, value: secondChunk }
      let wroteChunk = false
      while (!chunk.done) {
        const accepted = writeChunk(provider, id, chunk.value, verify)
        if (!(typeof accepted === 'boolean' ? accepted : await accepted)) {
          if (wroteChunk) {
            // An accepted prefix is already in the PTY, so this is not a clean refusal.
            throw new Error('PTY write acknowledgment unavailable: partial_write')
          }
          return false
        }
        onPrefixAccepted()
        wroteChunk = true
        if (!nextChunk.done) {
          // Yield through the check phase for abort/data callbacks without a clamped timer tick per 16 KiB.
          await new Promise((resolve) => setImmediate(resolve))
        }
        chunk = nextChunk
        nextChunk = chunks.next()
      }
      return true
    } catch (error) {
      return failedWrite(id, error, verify)
    }
  }

  return { writePtyProviderInput }
}
