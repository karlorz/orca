import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { TERMINAL_WRITE_MAX_PENDING_UNITS } from '../terminal/output-flow/terminal-write-coalescer'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../src/shared/terminal/replay/terminal-scrollback-policy'

describe('mobile RAM current bounds characterization', () => {
  it('pins terminal write max pending units to 512 KiB UTF-16 units', () => {
    expect(TERMINAL_WRITE_MAX_PENDING_UNITS).toBe(512 * 1024)
  })

  it('pins mobile native chat session MAX_MESSAGES binding in source to 2000', () => {
    const sessionSourcePath = fileURLToPath(
      new URL('./native-chat/conversation/use-mobile-native-chat-session.ts', import.meta.url)
    )
    const sessionSource = readFileSync(sessionSourcePath, 'utf8')
    expect(sessionSource).toMatch(/\bconst\s+MAX_MESSAGES\s*=\s*2000\b/)
  })

  it('pins the terminal document scrollback default to 5000', () => {
    expect(DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT).toBe(5000)
  })
})
