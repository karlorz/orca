import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runAgentCliUpdater } from './agent-cli-updater-process'

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let dir = ''
afterEach(() => {
  vi.useRealTimers()
  // A failed run must not leave the fake updater behind.
  try {
    readFileSync(join(dir, 'pids'), 'utf8')
      .trim()
      .split(' ')
      .forEach((pid) => alive(Number(pid)) && process.kill(Number(pid), 'SIGKILL'))
  } catch {
    // It never started.
  }
  rmSync(dir, { recursive: true, force: true })
})

function startFakeUpdater(body: string) {
  dir = mkdtempSync(join(tmpdir(), 'agent-cli-update-timeout-'))
  const program = join(dir, 'claude')
  writeFileSync(
    program,
    ['#!/bin/sh', `sleep 100000 & echo "$$ $!" > '${join(dir, 'pids')}'`, body].join('\n')
  )
  chmodSync(program, 0o755)
  return runAgentCliUpdater({
    program,
    args: [],
    cwd: dir,
    env: { PATH: process.env.PATH ?? '' }
  })
}

function updaterPids() {
  return readFileSync(join(dir, 'pids'), 'utf8').trim().split(' ').map(Number)
}

describe('runAgentCliUpdater', () => {
  it.skipIf(process.platform === 'win32')(
    'stops an updater that goes silent and never exits, and fails the update',
    async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let settled = false
      const run = startFakeUpdater('wait').finally(() => {
        settled = true
      })
      await vi.waitFor(
        async () => {
          await vi.advanceTimersByTimeAsync(1_000)
          expect(settled).toBe(true)
        },
        { timeout: 25_000, interval: 5 }
      )
      const result = await run
      const [updater, child] = updaterPids()
      expect(result.stoppedBecause).toBe('Stopped after 3 minutes without any output.')
      expect(alive(updater)).toBe(false)
      expect(alive(child)).toBe(false)
    },
    30_000
  )

  it.skipIf(process.platform === 'win32')(
    'settles after the updater exits even when a child it left holds its output',
    async () => {
      const result = await startFakeUpdater('exit 0')
      const [, child] = updaterPids()
      expect(result.stoppedBecause).toBe(
        'The updater exited but left a process holding its output.'
      )
      expect(alive(child)).toBe(false)
    },
    30_000
  )
})
