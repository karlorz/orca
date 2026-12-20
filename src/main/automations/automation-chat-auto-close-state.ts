import type { AutomationRunChatAutoClose } from '../../shared/automations/history/automation-run'
import type { WorkerAutoCloseState } from '../../shared/orchestration/workers/worker-auto-close'

export function automationChatAutoCloseState(
  lifecycle: AutomationRunChatAutoClose
): WorkerAutoCloseState {
  if (lifecycle.kept) {
    return { kept: true, automation: true }
  }
  return {
    kept: false,
    closesAt: lifecycle.closesAt === null ? null : new Date(lifecycle.closesAt).toISOString(),
    automation: true
  }
}
