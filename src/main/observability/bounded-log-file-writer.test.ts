import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBoundedLogFileWriter } from './bounded-log-file-writer'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})
async function logPath(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'orca-bounded-log-'))
  directories.push(path)
  return join(path, 'events.log')
}
describe('asynchronous log preparation', () => {
  it('retains queued records while preparation waits without creating the file early', async () => {
    const path = await logPath()
    const ready = Promise.withResolvers<void>()
    const writer = createBoundedLogFileWriter({
      filePath: path,
      maxBytes: 1024,
      maxFiles: 2,
      batchWindowMs: 1000,
      prepare: () => ready.promise,
      formatDroppedLine: (count) => `dropped:${count}\n`
    })
    writer.write('accepted\n')
    const flushing = writer.flush()
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    ready.resolve()
    await flushing
    expect(await readFile(path, 'utf8')).toBe('accepted\n')
    writer.close()
  })
  it('retries a transient preparation failure on the next batch and records the lost batch', async () => {
    const path = await logPath()
    let attempts = 0
    const writer = createBoundedLogFileWriter({
      filePath: path,
      maxBytes: 1024,
      maxFiles: 2,
      batchWindowMs: 1000,
      prepare: async () => {
        if (++attempts === 1) {
          throw new Error('temporary disk error')
        }
      },
      formatDroppedLine: (count) => `dropped:${count}\n`
    })
    writer.write('first\n')
    await writer.flush()
    writer.write('second\n')
    await writer.flush()
    expect(attempts).toBe(2)
    expect(await readFile(path, 'utf8')).toBe('dropped:1\nsecond\n')
    writer.close()
  })
})
