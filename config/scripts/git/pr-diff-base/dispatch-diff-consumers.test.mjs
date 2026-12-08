import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main as checkReactDoctor } from '../../static-analysis/react-doctor/check-react-doctor-changed.mjs'
import { collectAddedLineRanges } from '../../preflight/changed-checks/check-changed-code-quality.mjs'
import { listChangedFiles } from '../../static-analysis/ratchets/test-quality/check-flaky-test-pattern-ratchet.mjs'
import { listTouchedFiles } from '../../static-analysis/ratchets/react-compiler/check-react-compiler-compat-ratchet.mjs'
import {
  ledgerBaseCommit,
  verifyLedgerKeepsBase
} from '../../skills/bundle-generation/generate-skill-bundle-manifest.mjs'

const roots = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function commit(root, name, text) {
  writeFileSync(join(root, 'feature.ts'), text)
  git(root, ['add', '.'])
  git(root, ['commit', '--quiet', '-m', name])
  return git(root, ['rev-parse', 'HEAD'])
}

function history() {
  const root = mkdtempSync(join(tmpdir(), 'orca-dispatch-consumers-'))
  roots.push(root)
  git(root, ['init', '--quiet'])
  git(root, ['config', 'user.email', 'dispatch-base@example.com'])
  git(root, ['config', 'user.name', 'Dispatch Base'])
  const base = commit(root, 'base', 'export const value = 1\n')
  const feature = commit(root, 'feature', 'export const value = 2\nexport const added = true\n')
  git(root, ['commit', '--quiet', '--allow-empty', '-m', 'CI follow-up'])
  vi.stubEnv('GITHUB_EVENT_NAME', 'workflow_dispatch')
  vi.stubEnv('ORCA_CI_DISPATCH_BASE', base)
  vi.stubEnv('ORCA_CODE_QUALITY_BASE', 'missing-local-fallback')
  vi.stubEnv('ORCA_FLAKY_TEST_RATCHET_ALL', '')
  return { root, base, feature }
}

const consumers = [
  [
    'changed-code and React Doctor added-line collector',
    (root) => collectAddedLineRanges(root, null)
  ],
  ['React Doctor entry point', (root) => checkReactDoctor(root)],
  ['flaky-test changed files', (root) => listChangedFiles(root)],
  ['React Compiler touched files', (root) => listTouchedFiles(root)],
  ['released-digest ledger base', (root) => ledgerBaseCommit(root)],
  ['released-digest ledger verification', (root) => verifyLedgerKeepsBase({}, root)]
]

describe('manual dispatch feature-range consumers', () => {
  it('retains feature lines across a CI-only follow-up and ignores local fallback refs', () => {
    const { root, base, feature } = history()
    const result = collectAddedLineRanges(root, feature)
    expect(result.comparisonBase).toBe(base)
    expect([...result.rangesByFile.keys()]).toEqual(['feature.ts'])
    expect(result.rangesByFile.get('feature.ts')).toEqual([{ start: 1, end: 2 }])
    expect([...listChangedFiles(root)]).toEqual(['feature.ts'])
    expect([...listTouchedFiles(root)]).toEqual(['feature.ts'])
    expect(ledgerBaseCommit(root)).toBe(base)
  })

  it('refuses an unreadable released-digest ledger at an otherwise valid base', () => {
    const { root } = history()
    expect(() => verifyLedgerKeepsBase({}, root)).toThrow(/Cannot read .*dispatch diff base/)
  })

  it.each(consumers)('%s propagates an absent or invalid explicit base', (_label, consume) => {
    const { root } = history()
    for (const value of ['', 'HEAD^', '0'.repeat(40), git(root, ['rev-parse', 'HEAD'])]) {
      vi.stubEnv('ORCA_CI_DISPATCH_BASE', value)
      expect(() => consume(root)).toThrow()
    }
  })
})
