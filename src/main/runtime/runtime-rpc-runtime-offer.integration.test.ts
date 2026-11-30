import '../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import './rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { resolveEnvironmentPairingOffer } from '../../cli/runtime/pairing/environments'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { listWorktreesStrict } from '../git/worktrees/catalog/worktree-listing'
import { Store } from '../persistence/loading-store/store'
import { createSqliteTestStore, closeTestStores } from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from './orca-runtime'
import { OrcaRuntimeRpcServer } from './rpc/server/runtime-rpc'
import {
  authenticateMobileWsSession,
  createEncryptedWsResponseReader,
  sendEncryptedWsRequest,
  waitForWsClose
} from './rpc/server/testing/mobile-websocket.test-fixture'
import { PAIRING_METHODS } from './rpc/methods/pairing/pairing'
import { STATUS_METHODS } from './rpc/methods/host-management/status'
import { TERMINAL_QUERY_METHODS } from './rpc/methods/terminal/terminal-query-methods'

vi.mock('../git/worktrees/catalog/worktree-listing', () => ({
  listWorktreesStrict: vi.fn()
}))

const offerResponse = z.object({
  ok: z.literal(true),
  result: z.object({ available: z.literal(true), pairingUrl: z.string(), deviceId: z.string() })
})
const terminalResponse = z.object({
  ok: z.literal(true),
  result: z.object({
    terminals: z.array(z.object({ handle: z.string().min(1), ptyId: z.string() }))
  }),
  _meta: z.object({ runtimeId: z.string() })
})
let cliDirectory = ''
let cliEntry = ''

beforeAll(async () => {
  cliDirectory = mkdtempSync(join(tmpdir(), 'orca-cli-'))
  cliEntry = join(cliDirectory, 'cli.cjs')
  const builder = pathToFileURL(
    join(process.cwd(), 'config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs')
  ).href
  const built = await runProcess({
    program: process.execPath,
    args: [
      '--input-type=module',
      '-e',
      `import {buildOrcadCli} from ${JSON.stringify(builder)}; await buildOrcadCli(${JSON.stringify(cliEntry)});`
    ],
    env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
    timeoutMs: 60_000
  })
  expect(built.code, built.stderr).toBe(0)
})

afterAll(() => rmSync(cliDirectory, { recursive: true, force: true }))

async function cli(profile: string, args: string[]): Promise<unknown> {
  const result = await runProcess({
    program: process.execPath,
    args: [cliEntry, ...args, '--json'],
    env: {
      ...process.env,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_USER_DATA_PATH: profile,
      ORCA_ENVIRONMENT: '',
      ORCA_PAIRING_CODE: '',
      ORCA_REMOTE_PAIRING: ''
    },
    timeoutMs: 10_000
  })
  expect(result.timedOut).toBe(false)
  expect(result.code, `${result.stderr}\n${result.stdout}`).toBe(0)
  const response: unknown = JSON.parse(result.stdout)
  return response
}

describe('CLI runtime pairing against a headless server', () => {
  it.each(['git', 'folder'] as const)(
    'pairs a second client to the same %s workspace handles and refuses remote reminting',
    async (kind) => {
      const directory = mkdtempSync(join(tmpdir(), 'rp-'))
      const hostProfile = join(directory, 'h')
      const clientProfile = join(directory, 'client')
      const workspacePath = join(directory, 'workspace')
      for (const path of [hostProfile, clientProfile, workspacePath]) {
        mkdirSync(path)
      }
      const worktreeId = `repo-1::${workspacePath}`
      const store = createSqliteTestStore(Store, { dataFile: join(hostProfile, 'orca-data.json') })
      store.addRepo({
        id: 'repo-1',
        path: workspacePath,
        displayName: 'Pairing workspace',
        badgeColor: 'blue',
        addedAt: 1,
        kind
      })
      const worktrees = [
        {
          path: workspacePath,
          head: 'abc',
          branch: 'feature/pairing',
          isBare: false,
          isMainWorktree: true
        }
      ]
      vi.mocked(listWorktreesStrict).mockResolvedValue(worktrees)
      const runtime = new OrcaRuntimeService(store)
      const server = new OrcaRuntimeRpcServer({
        methods: [...PAIRING_METHODS, ...STATUS_METHODS, ...TERMINAL_QUERY_METHODS],
        runtime,
        userDataPath: hostProfile,
        enableWebSocket: true,
        pinnedBindHost: '127.0.0.1',
        wsPort: 0
      })
      runtime.registerPty('pairing-pty', worktreeId, null)

      try {
        await server.start()
        const mint = async (rotate = false) =>
          offerResponse.parse(
            await cli(hostProfile, [
              'pairing',
              'offer',
              '--scope',
              'runtime',
              '--pairing-address',
              '127.0.0.1',
              ...(rotate ? ['--rotate'] : [])
            ])
          )
        const first = await mint()
        const reused = await mint()
        expect(reused.result).toMatchObject({ deviceId: first.result.deviceId })
        const rotated = await mint(true)
        expect(rotated.result.deviceId).not.toBe(first.result.deviceId)
        expect(server.getDeviceRegistry()?.getDevice(first.result.deviceId)).toBeNull()
        expect(
          await cli(clientProfile, [
            'environment',
            'add',
            '--name',
            'headless',
            '--pairing-code',
            rotated.result.pairingUrl
          ])
        ).toMatchObject({ ok: true })
        const listArgs = ['terminal', 'list', '--worktree', `id:${worktreeId}`]
        const localList = terminalResponse.parse(await cli(hostProfile, listArgs))
        const pairedList = terminalResponse.parse(
          await cli(clientProfile, [...listArgs, '--environment', 'headless'])
        )
        const handles = localList.result.terminals.map((terminal) => terminal.handle)
        expect(localList.result.terminals).toEqual([
          expect.objectContaining({ ptyId: 'pairing-pty', handle: expect.any(String) })
        ])
        expect(pairedList.result.terminals.map((terminal) => terminal.handle)).toEqual(handles)
        expect(pairedList._meta.runtimeId).toBe(localList._meta.runtimeId)
        expect(pairedList._meta.runtimeId).toBe(runtime.getRuntimeId())

        const pairedOffer = await resolveEnvironmentPairingOffer(clientProfile, 'headless')
        const session = await authenticateMobileWsSession(encodePairingOffer(pairedOffer))
        const reader = createEncryptedWsResponseReader(session)
        const mintSpy = vi.spyOn(server, 'createPairingOffer')
        try {
          sendEncryptedWsRequest(session, {
            id: 'remote-remint',
            method: 'pairing.createOffer',
            params: { rotate: true }
          })
          expect(await reader.next('remote-remint')).toMatchObject({
            ok: false,
            error: { code: 'forbidden' }
          })
          expect(mintSpy).not.toHaveBeenCalled()
          expect(server.getDeviceRegistry()?.getDevice(rotated.result.deviceId)).not.toBeNull()
        } finally {
          reader.dispose()
          session.ws.close()
          await waitForWsClose(session.ws)
          mintSpy.mockRestore()
        }
      } finally {
        await server.stop()
        await closeTestStores()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )
})
