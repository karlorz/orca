import { OrchestrationError } from '../orchestration-error'

/** Grant issuance and delegated answers stay closed until commit-bound authority is implemented. */
export function requireReleasedQuestionAuthority(): void {
  throw new OrchestrationError(
    'questions_unsupported',
    'Exact-question delegation is an incomplete source draft and is unavailable on this host.',
    { effectsApplied: false }
  )
}
