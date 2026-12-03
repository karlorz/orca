import { isAbsolute, join } from 'node:path'
import { readFirstString } from './interactive-tool'
import { grokAgentHostProjectsDir } from './providers/grok/grok-agent-host-paths'
import {
  GROK_SESSION_ID_MAX_LENGTH,
  isSafeGrokSessionId,
  resolveGrokHomeDir
} from './providers/grok/grok-session-paths'
import { GROK_HOME_ENVELOPE_MAX_LENGTH, GROK_SESSION_CWD_MAX_LENGTH } from './listener-limits'

export function readBoundedString(
  record: Record<string, unknown>,
  keys: readonly string[],
  maxLength: number
): string | undefined {
  const value = readFirstString(record, keys)
  return value && value.length <= maxLength ? value : undefined
}

export function readGrokHomeEnvelope(record: Record<string, unknown>): string | undefined {
  const value = readBoundedString(record, ['grokHome'], GROK_HOME_ENVELOPE_MAX_LENGTH)
  if (!value || value !== value.trim() || !isAbsolute(value) || hasControlCharacter(value)) {
    return undefined
  }
  return value
}

export function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
}

type GrokSessionMetadata = {
  sessionId: string
  cwd?: string
  sessionsDir: string
  agentHostProjectsDir: string
}

export function readGrokSessionMetadata(
  hookPayload: Record<string, unknown>,
  grokHome?: string
): GrokSessionMetadata | undefined {
  const sessionId = readBoundedString(
    hookPayload,
    ['sessionId', 'session_id'],
    GROK_SESSION_ID_MAX_LENGTH
  )
  if (!sessionId || !isSafeGrokSessionId(sessionId)) {
    return undefined
  }
  const cwd = readBoundedString(
    hookPayload,
    ['cwd', 'workspaceRoot', 'workspace_root'],
    GROK_SESSION_CWD_MAX_LENGTH
  )
  // Prefer effective per-PTY/remote Grok home; older scripts fall back to the runtime home.
  const effectiveGrokHome = grokHome || resolveGrokHomeDir()
  return {
    sessionId,
    cwd,
    sessionsDir: join(effectiveGrokHome, 'sessions'),
    agentHostProjectsDir: grokAgentHostProjectsDir(effectiveGrokHome)
  }
}
