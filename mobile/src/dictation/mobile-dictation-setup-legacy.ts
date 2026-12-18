import type { Translate } from '../i18n/mobile-i18n'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

// Older runtimes predate models.list; show upgrade guidance. Keep the raw refusal because guidance needs both code and message.
export function isLegacyDesktopSpeechSetupReply(reply: RpcResponse): boolean {
  if (reply.ok) {
    return false
  }
  const message = reply.error?.message ?? ''
  return (
    message.includes('speech.models.list') &&
    (reply.error?.code === 'method_not_found' ||
      message.includes('not available to mobile clients'))
  )
}

// Headless servers lacked speech from 1.4.229 until #31174; name the required fix.
export function speechlessServerMessage(t: Translate): string {
  return t(
    'dictation.setup.serverUpdateRequired',
    'Update Orca on this server to use voice dictation.'
  )
}

export function isSpeechlessServerError(message: string): boolean {
  return message.startsWith('speech_unavailable')
}

/** A dictation refusal only a newer Orca on the computer, or the server it reaches, fixes. */
export function isDictationHostUpdateRefusal(message: string): boolean {
  return isSpeechlessServerError(message) || message === 'dictation_already_active'
}

/** A setup read only a newer Orca on the computer, or on the server it reaches, can answer. Its
 *  message is the old sentence, for a screen that doesn't show the shared update notice. */
export class DictationHostUpdateError extends Error {}

export function isSpeechlessServerReply(reply: RpcResponse): boolean {
  return !reply.ok && isSpeechlessServerError(reply.error?.message ?? '')
}
