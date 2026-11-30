import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type {
  NativeChatSettledTurns,
  NativeChatTurnStatus
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { MobileNativeChatRunPresentation } from '../projection/mobile-native-chat-run-descriptors'
import type { MobileNativeChatLiveLine } from './use-mobile-native-chat-turn-disclosure'
export type MobileNativeChatTurnDisclosureInput = {
  messages: readonly NativeChatMessage[]
  enabled: boolean
  isWorking: boolean
  workingStartedAt?: number | null
  settledTurns?: NativeChatSettledTurns | null
  turnJournal?: NativeChatTurnJournal | null
  thinking?: boolean
  activityText?: string | null
  stopping?: boolean
  lineYields?: boolean
  receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  scopeKey: string
  /** Off in a bot's chat, whose own edits are scratch files: its workers do the code work. */
  showsTurnDiffs?: boolean
}
export type MobileNativeChatTurnDisclosureResult = {
  active: NativeChatTurnStatus | null
  presentation: MobileNativeChatRunPresentation
  activeActivityText: string | null
  onToggleTurn: (turnKey: string) => void
  resolveRow: (index: number, message: NativeChatMessage) => MobileNativeChatTurnRow
  listMessages: readonly NativeChatMessage[]
  waitingRows: readonly { item: NativeChatMessage; index: number }[]
  liveLine: MobileNativeChatLiveLine | null
  onToggleReasoning: (key: string) => void
}
