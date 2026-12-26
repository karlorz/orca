export async function trackBotNewConversation(args: {
  trackConversation?: (sessionId: string, runId: string) => Promise<void>
  sessionId: string
  runId?: string
  autoClose?: boolean
  reusedSessionId?: string
}): Promise<void> {
  if (!args.runId || !args.autoClose || args.reusedSessionId) {
    return
  }
  await args.trackConversation?.(args.sessionId, args.runId).catch((error: unknown) => {
    console.warn('[automations] could not track a new bot conversation:', error)
  })
}
