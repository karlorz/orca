import { describe, expect, it } from 'vitest'
import { readAcpSessionCommands, type AcpDiscoveryConnection } from './acp-session-discovery'
import { AcpRpcError } from '../transport/acp-errors'
import { GROK_ACP_DIALECT } from '../acp-dialects/grok-dialect'

const CWD = '/workspace/chat'
const SESSION = 'discovery-1'
const COMMANDS = [{ name: 'compact', description: 'Compact the conversation' }]

type Listener = (event: unknown) => void

function makeConnection(options: {
  deletes?: boolean
  emitOnStart?: boolean
}): {
  connection: AcpDiscoveryConnection
  emitCommands: () => void
  startCalls: () => number
  deleted: string[]
} {
  const listeners = new Set<Listener>()
  let starts = 0
  const deleted: string[] = []
  const emitCommands = () => {
    for (const listener of listeners) {
      listener({
        kind: 'known',
        notification: {
          sessionId: SESSION,
          update: { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS }
        }
      })
    }
  }
  const connection = {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: options.deletes ? { delete: true } : {} }
    }),
    subscribe: (listener: Listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start: async () => {
      starts += 1
      if (options.emitOnStart) {
        emitCommands()
      }
      return { sessionId: SESSION }
    },
    deleteSession: async (sessionId: string) => {
      deleted.push(sessionId)
    },
    close: async () => true,
    onExit: () => {},
    rootVerdict: 'exited',
    lastCloseResult: { root: 'exited', tree: 'exited' },
    requestSessionFreeExtension: async () => {
      throw new AcpRpcError(-32601, 'Method not found')
    }
  } as unknown as AcpDiscoveryConnection
  return { connection, emitCommands, startCalls: () => starts, deleted }
}

const unsupported = async () => {
  throw new AcpRpcError(-32601, 'Method not found')
}

describe('readAcpSessionCommands session-free fallback', () => {
  it('does not start a session when context retires during an unsupported extension', async () => {
    const controller = new AbortController()
    let retired = false
    const rig = makeConnection({ deletes: true })
    await expect(
      readAcpSessionCommands({
        connection: rig.connection,
        dialect: GROK_ACP_DIALECT,
        cwd: CWD,
        signal: controller.signal,
        check: () => {
          controller.signal.throwIfAborted()
          if (retired) {
            throw new Error('ACP command context retired')
          }
        },
        disposableStorage: true,
        sessionFree: async () => {
          retired = true
          return unsupported()
        }
      })
    ).rejects.toThrow('ACP command context retired')
    expect(rig.startCalls()).toBe(0)
  })

  it('does not start a session when a deferred unsupported reply retires the context before fallback', async () => {
    const controller = new AbortController()
    let retired = false
    let release!: () => void
    const deferred = new Promise<never>((_, reject) => {
      release = () => {
        retired = true
        reject(new AcpRpcError(-32601, 'Method not found'))
      }
    })
    const rig = makeConnection({ deletes: true })
    const scan = readAcpSessionCommands({
      connection: rig.connection,
      dialect: GROK_ACP_DIALECT,
      cwd: CWD,
      signal: controller.signal,
      check: () => {
        controller.signal.throwIfAborted()
        if (retired) {
          throw new Error('ACP command context retired')
        }
      },
      disposableStorage: true,
      sessionFree: async () => {
        setTimeout(release, 0)
        return deferred
      }
    })
    await expect(scan).rejects.toThrow('ACP command context retired')
    expect(rig.startCalls()).toBe(0)
  })

  it('does not start a session when the signal aborts during an unsupported extension', async () => {
    const controller = new AbortController()
    const rig = makeConnection({ deletes: true })
    await expect(
      readAcpSessionCommands({
        connection: rig.connection,
        dialect: GROK_ACP_DIALECT,
        cwd: CWD,
        signal: controller.signal,
        check: () => controller.signal.throwIfAborted(),
        disposableStorage: true,
        sessionFree: async () => {
          controller.abort()
          return unsupported()
        }
      })
    ).rejects.toThrow()
    expect(rig.startCalls()).toBe(0)
  })

  it('falls back to a session and deletes it when deletion is advertised', async () => {
    const rig = makeConnection({ deletes: true, emitOnStart: true })
    const result = await readAcpSessionCommands({
      connection: rig.connection,
      dialect: GROK_ACP_DIALECT,
      cwd: CWD,
      signal: new AbortController().signal,
      check: () => {},
      disposableStorage: false,
      sessionFree: unsupported
    })
    expect(result).toEqual({
      commands: [{ name: 'compact', kind: 'command', description: 'Compact the conversation' }],
      fromAgent: true
    })
    expect(rig.startCalls()).toBe(1)
    expect(rig.deleted).toEqual([SESSION])
  })

  it('falls back to a session when disposable storage is proven, leaving deletion to the caller', async () => {
    const rig = makeConnection({ deletes: false, emitOnStart: true })
    const result = await readAcpSessionCommands({
      connection: rig.connection,
      dialect: GROK_ACP_DIALECT,
      cwd: CWD,
      signal: new AbortController().signal,
      check: () => {},
      disposableStorage: true,
      sessionFree: unsupported
    })
    expect(result.fromAgent).toBe(true)
    expect(rig.startCalls()).toBe(1)
    expect(rig.deleted).toEqual([])
  })

  it('starts no session without deletion or disposable storage', async () => {
    const rig = makeConnection({ deletes: false })
    const result = await readAcpSessionCommands({
      connection: rig.connection,
      dialect: GROK_ACP_DIALECT,
      cwd: CWD,
      signal: new AbortController().signal,
      check: () => {},
      disposableStorage: false,
      sessionFree: unsupported
    })
    expect(result).toEqual({ commands: undefined, fromAgent: false })
    expect(rig.startCalls()).toBe(0)
  })
})
