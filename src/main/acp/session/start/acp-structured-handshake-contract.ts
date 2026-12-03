import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'
import type { AcpStructuredPrompts } from '../../requests/acp-structured-prompts'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import type { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpLoadHistoryFrame } from '../../history/acp-history-replay'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'
export type AcpHandshakeInput = {
  acquire: StructuredAgentSessionAcquireInput
  signal: AbortSignal
  deps: AcpStructuredSessionAdapterDeps
  generation: string
  launch: AcpStructuredLaunch
  connection: AcpStructuredConnection
  options: AcpStructuredOptions
  prompts: AcpStructuredPrompts
  child: AcpStructuredChild
  abandoned: () => boolean
  lanes: {
    create: (providerSessionId: string, attaching?: boolean) => AcpStructuredLane
    clear: () => void
    /** The attach window is over: what the agent replayed in it, when it was kept. */
    finishLoad: () => AcpLoadHistoryFrame[] | null
    setReadingPaused?: (paused: boolean) => void
  }
  onSettled: AcpStructuredTurnsDeps['settle']
  onSessionLost: AcpStructuredTurnsDeps['sessionLost']
  poisoned?: { has: (id: string) => boolean; clear: (id: string) => void }
  onCancelTimeout?: AcpStructuredTurnsDeps['onCancelTimeout']
}
