import { runProcess } from '@orca/process-host'
import { build } from 'esbuild'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import type { AutomationRunTerminalHistory } from '../../../shared/automations/history/automation-run'
import {
  EPOCH,
  RECEIPT,
  RUN_ID,
  lifecycleController,
  openLiveStore,
  readRun,
  seedDatabase
} from './automation-run-terminal-sqlite-reopen.fixture'

const childMode = process.env.ORCA_ITEM148_CHILD
const roots: string[] = []
let bundleRoot = ''
let writerPath = process.env.ORCA_ITEM148_WRITER ?? ''
let backupPath = process.env.ORCA_ITEM148_BACKUP ?? ''
const testFile =
  'src/main/automations/terminal-retirement/automation-run-terminal-sqlite-reopen.test.ts'

beforeAll(async () => {
  if (childMode) {
    return
  }
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-item148-worker-'))
  writerPath = join(bundleRoot, 'profile-state-writer-worker-entry.js')
  backupPath = join(bundleRoot, 'profile-state-backup-worker-entry.js')
  for (const [entry, outfile] of [
    ['writer/profile-state-writer-worker-entry.ts', writerPath],
    ['backup/profile-state-backup-worker-entry.ts', backupPath]
  ] as const) {
    await build({
      entryPoints: [resolve('src/main/persistence/profile-state', entry)],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    })
  }
})

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
  if (bundleRoot) {
    rmSync(bundleRoot, { recursive: true, force: true })
  }
})

function profile(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-item148-reopen-'))
  roots.push(root)
  seedDatabase(root, ProfileStateSqliteAuthority)
  return root
}

async function child(root: string, mode: string): Promise<void> {
  const result = await runProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: [
      resolve('node_modules/vitest/vitest.mjs'),
      'run',
      '--config',
      'config/vitest.config.ts',
      testFile,
      '-t',
      '^item148-child$',
      '--maxWorkers=1',
      '--no-file-parallelism',
      '--testTimeout=30000',
      '--hookTimeout=30000'
    ],
    cwd: process.cwd(),
    env: {
      ...process.env,
      ORCA_ITEM148_CHILD: mode,
      ORCA_ITEM148_ROOT: root,
      ORCA_ITEM148_WRITER: writerPath,
      ORCA_ITEM148_BACKUP: backupPath,
      ORCA_ITEM148_EPOCH: String(EPOCH),
      ORCA_BACKGROUND_LAUNCH: '1'
    },
    timeoutMs: 90_000,
    maxOutputBytes: 128 * 1024,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
  expect(result.timedOut, result.stderr).toBe(false)
  expect(result.outputTruncated, result.stderr).toBe(false)
  expect(result.code, `${mode}\n${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.signal).toBeNull()
  expect(result.stdout).toContain(`ITEM148_CHECKPOINT ${mode} ${EPOCH}`)
}

it.skipIf(Boolean(childMode))(
  'Keep survives real writer shutdown and a fresh process',
  async () => {
    const root = profile()
    await child(root, 'keep-write')
    await child(root, 'keep-read')
  },
  420_000
)

it.skipIf(Boolean(childMode))(
  'busy reset generation survives real SQLite reopen',
  async () => {
    const root = profile()
    await child(root, 'busy-write')
    await child(root, 'busy-read')
  },
  420_000
)

it.skipIf(Boolean(childMode))(
  'legacy first-enable grace is durable across two fresh processes',
  async () => {
    const root = profile()
    await child(root, 'legacy-write')
    await child(root, 'legacy-read')
  },
  420_000
)

it.skipIf(Boolean(childMode))(
  'history transitions and lifecycle removal retain unrelated scheduling',
  async () => {
    const root = profile()
    await child(root, 'history-write')
    await child(root, 'history-stop')
    await child(root, 'history-retire')
    await child(root, 'history-read')
  },
  420_000
)

it.skipIf(!childMode)(
  'item148-child',
  async () => {
    const root = process.env.ORCA_ITEM148_ROOT
    if (!root || Number(process.env.ORCA_ITEM148_EPOCH) !== EPOCH) {
      throw new Error('Missing parent profile or logical epoch')
    }
    const store = await openLiveStore(root, writerPath, backupPath)
    const closer = lifecycleController(store, () => EPOCH)
    try {
      expect(existsSync(join(root, 'profile-state.db.pre-migration.db'))).toBe(true)
      expect(store.listAutomations()[0]).toMatchObject({
        id: 'automation-fixture',
        enabled: true,
        nextRunAt: EPOCH + 86_400_000
      })
      expect(readRun(store).outputSnapshot?.content).toBe('fixture output')
      if (childMode === 'keep-write') {
        await closer.trackTerminal(RUN_ID, RECEIPT)
        await closer.setTerminalKeptOpen(RUN_ID, true)
      } else if (childMode === 'keep-read') {
        expect(readRun(store).terminalAutoClose).toMatchObject({
          kept: true,
          closesAt: null,
          activityGeneration: 0,
          firstEnableGraceVersion: 1
        })
        await closer.sweep()
        expect(readRun(store).terminalAutoClose?.kept).toBe(true)
      } else if (childMode === 'busy-write' || childMode === 'legacy-write') {
        const legacy = childMode === 'legacy-write'
        store.updateAutomationRunTerminalAutoClose(readRun(store), {
          ...RECEIPT,
          workspaceId: readRun(store).workspaceId,
          closesAt: EPOCH - 1,
          kept: false,
          activityGeneration: 0,
          ...(legacy ? {} : { firstEnableGraceVersion: 1 as const })
        })
        await store.flushPendingOrThrowAsync()
        if (legacy) {
          const idle = lifecycleController(store, () => EPOCH, 'idle')
          try {
            await idle.sweep()
          } finally {
            idle.stop()
          }
        } else {
          await closer.sweep()
        }
      } else if (childMode === 'busy-read') {
        expect(readRun(store).terminalAutoClose).toMatchObject({
          closesAt: null,
          activityGeneration: 1,
          firstEnableGraceVersion: 1
        })
      } else if (childMode === 'legacy-read') {
        expect(readRun(store).terminalAutoClose).toMatchObject({
          closesAt: EPOCH + 120_000,
          firstEnableGraceVersion: 1
        })
        const later = lifecycleController(store, () => EPOCH + 30_000, 'idle')
        try {
          await later.sweep()
          expect(readRun(store).terminalAutoClose?.closesAt).toBe(EPOCH + 120_000)
        } finally {
          later.stop()
        }
      } else if (childMode === 'history-write') {
        await closer.trackTerminal(RUN_ID, RECEIPT)
        const history: AutomationRunTerminalHistory = {
          worktreeId: 'repo-local::/fixture/local',
          paneKey: RECEIPT.paneKey,
          ptyId: RECEIPT.ptyId,
          incarnationId: RECEIPT.incarnationId,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'fixture-provider' },
          executionHostId: 'local',
          connectionId: null,
          accountId: null,
          operationId: 'fixture-retirement',
          state: 'archived'
        }
        store.persistAutomationRunTerminalHistory(readRun(store), history)
      } else if (childMode === 'history-stop') {
        const history = readRun(store).terminalHistory
        expect(history?.state).toBe('archived')
        if (!history) {
          throw new Error('Missing archived history')
        }
        store.persistAutomationRunTerminalHistory(readRun(store), { ...history, state: 'stopped' })
      } else if (childMode === 'history-retire') {
        const history = readRun(store).terminalHistory
        expect(history?.state).toBe('stopped')
        if (!history) {
          throw new Error('Missing stopped history')
        }
        store.persistAutomationRunTerminalHistory(readRun(store), { ...history, state: 'retired' })
        store.updateAutomationRunTerminalAutoClose(readRun(store), null)
      } else if (childMode === 'history-read') {
        expect(readRun(store).terminalAutoClose).toBeUndefined()
        expect(readRun(store).terminalHistory).toMatchObject({
          operationId: 'fixture-retirement',
          state: 'retired',
          accountId: null,
          incarnationId: 'inc-fixture',
          providerSession: { id: 'fixture-provider' }
        })
      } else {
        throw new Error(`Unknown owned child mode: ${childMode}`)
      }
      await store.flushPendingOrThrowAsync()
    } finally {
      closer.stop()
      await store.freezeWritesAsync()
    }
    console.log(`ITEM148_CHECKPOINT ${childMode} ${EPOCH}`)
  },
  30_000
)
