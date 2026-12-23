import { describe, expect, it } from 'vitest'
import {
  decodeAdmissionUtf8,
  parseInheritedAdmissionJson,
  readInheritedAdmissionBytes
} from './daemon-adapter-qualification-stdin'
import { MAX_QUALIFICATION_MANIFEST_BYTES } from './daemon-adapter-qualification-types'

describe('qualification inherited stdin admission', () => {
  it('skips tty/none channels and rejects oversized or invalid JSON', async () => {
    await expect(readInheritedAdmissionBytes({ mode: 'tty' })).resolves.toBeNull()
    await expect(readInheritedAdmissionBytes({ mode: 'none' })).resolves.toBeNull()
    await expect(
      readInheritedAdmissionBytes({
        mode: 'data',
        deadlineMs: 50,
        read: async () => Buffer.alloc(MAX_QUALIFICATION_MANIFEST_BYTES + 1)
      })
    ).rejects.toMatchObject({ code: 'stdin_too_large' })
    expect(() => parseInheritedAdmissionJson(Buffer.from('not-json'))).toThrowError(/stdin_json/)
    expect(() => parseInheritedAdmissionJson(Buffer.from('[]'))).toThrowError(/stdin_json/)
    expect(() => decodeAdmissionUtf8(Buffer.from([0xff, 0xfe]))).toThrowError(/stdin_utf8/)
  })

  it('rejects a second oversized read on the same data-channel reader', async () => {
    let reads = 0
    const channel = {
      mode: 'data' as const,
      deadlineMs: 50,
      read: async () => {
        reads += 1
        return reads === 1 ? Buffer.from('{"a":1}') : Buffer.alloc(MAX_QUALIFICATION_MANIFEST_BYTES + 1)
      }
    }
    await expect(readInheritedAdmissionBytes(channel)).resolves.toEqual(Buffer.from('{"a":1}'))
    await expect(readInheritedAdmissionBytes(channel)).rejects.toMatchObject({ code: 'stdin_too_large' })
  })

  it('times out a data-channel read that never completes', async () => {
    await expect(
      readInheritedAdmissionBytes({
        mode: 'data',
        deadlineMs: 20,
        read: async () => new Promise(() => undefined)
      })
    ).rejects.toMatchObject({ code: 'stdin_deadline' })
  })
})
