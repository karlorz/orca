import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  AutomationOwnerPrecondition,
  AutomationOwnerFenceOperation
} from '../../../../shared/automations/ownership/automation-owner-precondition'
export function assertRuntimeAutomationOwner(
  store: RuntimeStore | null,
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  operation: AutomationOwnerFenceOperation
): void {
  if (!store?.assertAutomationOwnerFence) {
    if (expectedOwner) {
      throw new Error('runtime_unavailable')
    }
    return
  }
  store.assertAutomationOwnerFence({ id, expectedOwner, operation })
}
