import { normalizeGrokPromptId } from './listener-limits'
import { readGrokSessionMetadata } from './grok-session-metadata'

const completedResults = new Map<string, string>()
export function completedGrokResultKey(
  record: Record<string, unknown>,
  home?: string
): string | null {
  const metadata = readGrokSessionMetadata(record, home)
  const prompt = normalizeGrokPromptId(record.promptId ?? record.prompt_id)
  return metadata && prompt
    ? JSON.stringify([metadata.sessionsDir, metadata.cwd, metadata.sessionId, prompt])
    : null
}
export function getCachedGrokCompletedResult(key: string): string | undefined {
  const result = completedResults.get(key)
  if (result !== undefined) {
    completedResults.delete(key)
    completedResults.set(key, result)
  }
  return result
}
export function cacheGrokCompletedResult(key: string, result: string | undefined): void {
  completedResults.delete(key)
  if (result !== undefined) {
    completedResults.set(key, result)
  }
  while (completedResults.size > 64) {
    const oldest = completedResults.keys().next().value
    if (oldest === undefined) {
      break
    }
    completedResults.delete(oldest)
  }
}
