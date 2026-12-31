import { foldBotItemNotes } from '../../../../../../src/shared/bots/items/bot-item-note-runs'
import { nativeChatTurnMembership } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatRowsInDrawOrder } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatTurnDisclosureInput } from './mobile-native-chat-turn-disclosure-types'

const NO_TURN_KEYS: readonly undefined[] = []

export function mobileNativeChatTurnSourceRows(
  messages: readonly NativeChatMessage[],
  enabled: boolean,
  turnJournal: MobileNativeChatTurnDisclosureInput['turnJournal']
) {
  if (!enabled) {
    return {
      rows: foldBotItemNotes(messages),
      turnKeys: NO_TURN_KEYS,
      liveTurnKey: undefined,
      unresolvedRowIds: undefined,
      partialTurnKey: undefined
    }
  }
  const membership = nativeChatTurnMembership(messages, turnJournal)
  const turnKeys = nativeChatRowsInDrawOrder(membership.turnKeys, membership.drawOrder)
  return {
    rows: foldBotItemNotes(nativeChatRowsInDrawOrder(messages, membership.drawOrder), turnKeys),
    turnKeys,
    liveTurnKey: membership.liveTurnKey,
    partialTurnKey: membership.partialTurnKey,
    unresolvedRowIds: membership.unresolvedRowIds
  }
}

export function latestAssistantMessageId(
  rows: readonly { role: string; id: string }[]
): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].role === 'assistant') {
      return rows[i].id
    }
  }
  return null
}
