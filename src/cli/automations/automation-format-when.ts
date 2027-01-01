import type { Automation } from '../../shared/automations/automation-definition'
import { formatAutomationSchedule } from '../../shared/automations/scheduling/automation-schedules'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import { describeAutomationEventTrigger } from './automation-event-trigger-spec'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/chats/bot-chat-row'
import { formatLocalTime } from '../output/local-time'

/** "agent: codex · gpt-6.1-terra · effort high (own)", or the bot's when it has none. */
export function formatBotAgent(target: NonNullable<Automation['bot']>): string {
  if (target.runsIn !== 'new') {
    return "agent: the chat's (a run continues the chat on its agent)"
  }
  const setup = target.agentSetup
  if (!setup) {
    return "agent: the bot's"
  }
  const choices = [
    setup.launch?.model,
    ...Object.entries(setup.launch?.options ?? {}).map(([key, value]) => `${key} ${value}`)
  ].filter(Boolean)
  return `agent: ${[setup.agent, ...choices].join(' · ')} (own)`
}

// An event-only automation keeps a schedule no Orca reaches; show what starts it instead.
export function formatWhen(automation: Automation): string {
  const events = (automation.on ?? []).map(describeAutomationEventTrigger)
  if (automation.once) {
    return `${formatOnce(automation)}${events.length > 0 ? `: ${events.join('; ')}` : ''}`
  }
  if (!hasAutomationSchedule(automation)) {
    return events.length > 0 ? `runs on events: ${events.join('; ')}` : 'never runs'
  }
  const schedule = `${formatAutomationSchedule(automation.rrule)}  next: ${new Date(automation.nextRunAt).toISOString()}`
  return events.length > 0 ? `${schedule}  also on ${events.length} event(s)` : schedule
}

// A wait: one run, then Orca deletes it.
export function formatOnce(automation: Automation): string {
  const by = automation.once?.by
  if (by === undefined) {
    return automation.bot
      ? `runs once, on an event or after 7 days if nothing came`
      : `runs once, only on an event (ends unrun 7 days after it was made)`
  }
  // A reminder: no event, so only its time starts it.
  return (automation.on ?? []).length === 0
    ? `runs once at ${formatLocalTime(by, true)}`
    : `runs once, on an event or at ${new Date(by).toISOString()}, whichever comes first`
}

/** A bot automation that runs in a chosen chat, as --runs-in takes it, with that chat's saved title. */
export function formatRunsInChat(automation: Automation): string | null {
  const chat = automation.bot?.chat
  return chat
    ? `runs in: ${BOT_CHAT_ID_PREFIX}${chat.sessionId}${chat.title ? `  ${JSON.stringify(chat.title)}` : ''}`
    : null
}
