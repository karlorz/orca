import { describe, expect, it } from 'vitest'
import { readGrokCommandCatalog } from './grok-command-catalog'
import { AcpRpcError } from '../transport/acp-errors'

const CWD = '/workspace/chat'

describe('readGrokCommandCatalog', () => {
  it('falls back to the underscore extension on method-not-found', async () => {
    const methods: string[] = []
    const commands = await readGrokCommandCatalog(
      {
        requestSessionFreeExtension: async (method, params) => {
          methods.push(method)
          expect(params).toEqual({ cwd: CWD })
          if (method === 'x.ai/commands/list') {
            throw new AcpRpcError(-32601, 'Method not found')
          }
          return { commands: [{ name: 'goal', description: 'Set a goal' }] }
        }
      },
      CWD
    )
    expect(methods).toEqual(['x.ai/commands/list', '_x.ai/commands/list'])
    expect(commands).toEqual([{ name: 'goal', description: 'Set a goal' }])
  })

  it('returns an empty catalog without error when the agent reports no commands', async () => {
    expect(
      await readGrokCommandCatalog(
        { requestSessionFreeExtension: async () => ({ commands: [] }) },
        CWD
      )
    ).toEqual([])
  })

  it('rejects a malformed reply and rethrows non-method-not-found errors', async () => {
    await expect(
      readGrokCommandCatalog({ requestSessionFreeExtension: async () => ({ commands: 'bad' }) }, CWD)
    ).rejects.toThrow('grok did not list its commands')
    const failure = new AcpRpcError(-32603, 'Internal error')
    await expect(
      readGrokCommandCatalog(
        { requestSessionFreeExtension: async () => Promise.reject(failure) },
        CWD
      )
    ).rejects.toBe(failure)
  })
})
