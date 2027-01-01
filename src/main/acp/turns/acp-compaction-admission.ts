import type { AcpStructuredTurnsDeps, AcpTurnSend as Send } from './acp-turn-dispatch-contract'
import type { StructuredAgentSessionCommandRun } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AgentSessionCommandAdmission } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-outcome'
import { acpCompactPrompt } from './acp-compaction-turn'

export async function admitAcpCompaction(
  command: StructuredAgentSessionCommandRun,
  deps: AcpStructuredTurnsDeps,
  host: { busy: () => boolean; clearStop: () => void; run: (send: Send, promptId: string) => void }
): Promise<AgentSessionCommandAdmission> {
  if (host.busy()) {
    throw new Error(`${deps.agentName} is still working`)
  }
  const { lane } = deps
  const agentTurn = lane.openTurnId
  // A backed-up journal admits the agent turn's end later; adopt the command after it.
  if (lane.agentTurn.end() && agentTurn !== null) {
    await lane.whenTurnLeaves(agentTurn)
    if (host.busy()) {
      throw new Error(`${deps.agentName} is still working`)
    }
  }
  const send: Send = {
    clientMessageId: command.clientMessageId,
    prompt: acpCompactPrompt(command.instructions, deps.compactCommand),
    requestedAt: deps.now()
  }
  lane.beginCommand(command)
  host.clearStop()
  try {
    const opened = lane.translator.openPrompt(
      send.clientMessageId,
      send.requestedAt,
      command.turnId
    )
    host.run(send, opened.promptId)
  } catch (error) {
    lane.forgetCommand(command.turnId)
    throw error
  }
  return { state: 'accepted', providerIdentity: null }
}
