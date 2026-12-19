import {
  acpPromptRequestedRenameTitle,
  type AcpRequestedRename
} from '../timeline/acp-session-title'
import type { AcpTurnFlight } from './acp-structured-turn-flight'

/** Newest first, with the steers released into the active turn until that turn ends. Runs per
 *  update, so it walks the lists in place. */
export function requestedAcpRename(
  flight: Pick<AcpTurnFlight, 'steering' | 'joined' | 'active'>,
  availableCommands?: readonly { name: string }[]
): AcpRequestedRename | null {
  const { steering, joined, active } = flight
  for (let index = steering.length + joined.length - 1; index >= -1; index -= 1) {
    const nextFlight =
      index >= joined.length ? steering[index - joined.length] : index >= 0 ? joined[index] : active
    if (!nextFlight) {
      continue
    }
    const title = acpPromptRequestedRenameTitle(nextFlight.send.prompt, availableCommands)
    if (title !== null) {
      return { requestId: nextFlight.send.clientMessageId, title }
    }
  }
  return null
}

/** The running prompt is this command as the person sent it, whatever follows its name. */
export function acpTurnTypedCommand(
  flight: Pick<AcpTurnFlight, 'active'>,
  command: string
): boolean {
  const block = flight.active?.send.prompt.find(({ type }) => type === 'text')
  const text = block?.type === 'text' ? block.text.trimStart() : ''
  return text.startsWith(command) && !/^[\w-]/.test(text.slice(command.length))
}
