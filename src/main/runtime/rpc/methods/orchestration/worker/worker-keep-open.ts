import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { WorkerTerminalReleaseRuntime } from '../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { FederatedDispatchRow } from '../../../../orchestration/db/orchestration-records'
import { keptOpenStopRefusal } from '../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import {
  findWorkerBoundTerminalByPane,
  keepPaneOpen,
  paneAutoCloseState
} from '../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { callFederatedWorkerShow } from './observation/worker-observation'
import { resolveStructuredWorkerIdentityForSession } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  OrchestrationWorkerKeepOpenParams,
  OrchestrationWorkerSubjectParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-release-params'

export const ORCHESTRATION_WORKER_KEEP_OPEN_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerAutoClose',
    access: {
      kind: 'reads',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationWorkerSubjectParams,
    handler: (params, { runtime }) => {
      return { autoClose: readAutoClose(runtime, params) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerKeepOpen',
    access: {
      kind: 'writes',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationWorkerKeepOpenParams,
    handler: async (params, { runtime }) => {
      return { autoClose: await keepAutoClose(runtime, params) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTerminalUserInput',
    access: {
      kind: 'writes',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationWorkerSubjectParams,
    // Older clients still report typing; only Keep open keeps a worker now, so this records nothing.
    handler: () => ({ changed: 0 })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerChatTouch',
    access: {
      kind: 'writes',
      targets: { paneKey: 'worker', sessionId: 'worker', terminal: 'worker' }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: OrchestrationWorkerSubjectParams,
    // Older clients still report viewing; answered like typing, without `pending`, so they stop retrying.
    handler: () => ({ changed: 0 })
  })
]

function genuineWorkerPaneKey(
  runtime: OrcaRuntimeService,
  params: { paneKey?: string; sessionId?: string; terminal?: string }
): string | null {
  const db = runtime.getOrchestrationDb()
  if (params.sessionId) {
    return resolveStructuredWorkerIdentityForSession(params.sessionId, db)?.paneKey ?? null
  }
  const paneKey =
    params.paneKey ?? (params.terminal ? runtime.getTerminalPaneKey(params.terminal) : null)
  if (!paneKey) {
    return null
  }
  if (paneAutoCloseState(db, runtime, paneKey) || findWorkerBoundTerminalByPane(db, paneKey)) {
    return paneKey
  }
  return null
}

function automationTerminalPaneKey(
  runtime: OrcaRuntimeService,
  params: { paneKey?: string; terminal?: string }
): string | null {
  return params.paneKey ?? (params.terminal ? runtime.getTerminalPaneKey(params.terminal) : null)
}

function readAutoClose(
  runtime: OrcaRuntimeService,
  params: { paneKey?: string; sessionId?: string; terminal?: string }
) {
  const workerPane = genuineWorkerPaneKey(runtime, params)
  if (workerPane) {
    return paneAutoCloseState(runtime.getOrchestrationDb(), runtime, workerPane)
  }
  if (params.sessionId) {
    return runtime.readAutomationChatAutoClose(params.sessionId)
  }
  const paneKey = automationTerminalPaneKey(runtime, params)
  return paneKey ? runtime.readAutomationRunTerminalAutoClose(paneKey) : null
}

async function keepAutoClose(
  runtime: OrcaRuntimeService,
  params: { paneKey?: string; sessionId?: string; terminal?: string; keep: boolean }
) {
  const workerPane = genuineWorkerPaneKey(runtime, params)
  if (workerPane) {
    const db = runtime.getOrchestrationDb()
    if (params.keep) {
      keepPaneOpen(db, workerPane)
    } else {
      db.allowWorkerTerminalAutoClose(workerPane, (resource) =>
        runtime.isWorkerAgentInTurn(resource) ? null : Date.now()
      )
    }
    return paneAutoCloseState(db, runtime, workerPane)
  }
  if (params.sessionId) {
    return runtime.setAutomationChatKeptOpen(params.sessionId, params.keep)
  }
  const paneKey = automationTerminalPaneKey(runtime, params)
  return paneKey ? runtime.setAutomationTerminalKeptOpen(paneKey, params.keep) : null
}

/** Stop changes this side before the worker's host can refuse a kept worker, so the host is asked first;
 *  without an answer nothing is stopped. Hosts that predate Keep open answer without `keptOpen`. */
export async function refuseFederatedStopWhileKeptOpen(
  runtime: WorkerTerminalReleaseRuntime,
  federated: FederatedDispatchRow
): Promise<void> {
  const shown = await callFederatedWorkerShow(runtime, federated).catch((error: unknown) => {
    if (error instanceof OrchestrationError) {
      throw error
    }
    throw new OrchestrationError(
      'remote_runtime_unavailable',
      `Could not check whether the user kept Dispatch ${federated.dispatch_id} open on ${federated.environment_name}, so it was not stopped. Retry worker-stop. (${error instanceof Error ? error.message : String(error)})`
    )
  })
  if (shown.keptOpen === true) {
    throw keptOpenStopRefusal(federated.dispatch_id)
  }
}
