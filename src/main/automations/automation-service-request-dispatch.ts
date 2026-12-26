import type { Store } from '../persistence/loading-store/store'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationPrecheckResult,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import {
  resolveAutomationRunTarget,
  type AutomationRunTargetResult
} from './ownership/run-target-resolution'
import type { CancellableRunWriter } from './run-history/run-writer'
import type { AutomationServiceOptions } from './automation-service-options'
import type { AutomationRunCompletionWatcher } from './observation/run-completion-watcher'
import type { AutomationChatAutoClose } from './automation-chat-auto-close'
import { armFreshAutoClose, availableAutomationLauncher } from './arm-fresh-auto-close'

export function resolveAutomationServiceTarget(
  store: Store,
  automation: Automation,
  allowRemoteHostScheduling: boolean
): AutomationRunTargetResult {
  return resolveAutomationRunTarget(store, automation, { allowRemoteHostScheduling })
}

export async function requestAutomationServiceDispatch(args: {
  store: Store
  runs: CancellableRunWriter
  stopped: boolean
  dispatchGeneration: number
  generation: number
  automation: Automation
  run: AutomationRun
  target: AutomationRunTargetResult
  allowRemoteHostScheduling: boolean
  opts: AutomationServiceOptions
  runPrecheck: (signal: AbortSignal) => Promise<AutomationPrecheckResult | null>
  markDispatchResult: (result: AutomationDispatchResult) => Promise<AutomationRun>
  completionWatcher: AutomationRunCompletionWatcher | null
  chatAutoClose: AutomationChatAutoClose | null
}): Promise<AutomationRun> {
  const { requestAutomationDispatch } = await import('./dispatch/automation-dispatch-request')
  const launcher = () => availableAutomationLauncher(args.opts.terminalLauncher)
  return requestAutomationDispatch(
    {
      store: args.store,
      runs: args.runs,
      isActive: () => !args.stopped && args.generation === args.dispatchGeneration,
      launcher,
      botDispatcher: args.opts.botDispatcher ?? null,
      chatDispatcher:
        args.allowRemoteHostScheduling || launcher() ? (args.opts.chatDispatcher ?? null) : null,
      resolveTarget: (automation) =>
        resolveAutomationRunTarget(args.store, automation, {
          allowRemoteHostScheduling: args.allowRemoteHostScheduling
        }),
      ...(args.opts.onRunRefused ? { onRunRefused: args.opts.onRunRefused } : {}),
      onLaunchTimedOut: () => args.opts.onRunNotLaunched?.(args.automation),
      runPrecheck: args.runPrecheck,
      markDispatchResult: args.markDispatchResult,
      watchRun: (dispatched) => args.completionWatcher?.watch(dispatched),
      armFreshAutoClose: (receipt) => armFreshAutoClose(args.chatAutoClose, receipt, args.run.id)
    },
    args.automation,
    args.run,
    args.target
  )
}
