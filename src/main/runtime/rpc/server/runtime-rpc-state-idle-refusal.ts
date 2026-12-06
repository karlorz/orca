import type { RpcResponse } from '../core'
import { errorResponse } from '../responses/rpc-response'
import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'

/** Parse a fenced client's request id and refuse it. Candidate fences keep a blank runtime id. */
export function idleStopRefusal(
  rawMessage: string,
  candidateFenced: boolean,
  runtimeId: () => string
): RpcResponse {
  let id = 'unknown'
  try {
    const parsed: unknown = JSON.parse(rawMessage)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'id' in parsed &&
      typeof parsed.id === 'string' &&
      parsed.id.length > 0
    ) {
      id = parsed.id
    }
  } catch {}
  if (candidateFenced) {
    // No runtime id: a client waiting on a restart must not read this build as the new server yet.
    return errorResponse(
      id,
      { runtimeId: '' },
      'runtime_unavailable',
      'This server is still completing an update; retry shortly.'
    )
  }
  return errorResponse(
    id,
    { runtimeId: runtimeId() },
    RUNTIME_IDLE_STOPPED_ERROR_CODE,
    RUNTIME_IDLE_STOPPED_MESSAGE
  )
}
