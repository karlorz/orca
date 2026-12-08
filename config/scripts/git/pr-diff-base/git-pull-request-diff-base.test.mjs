import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resolvePullRequestDiffBase,
  selectPullRequestDiffBase
} from './git-pull-request-diff-base.mjs'

const PUSH_BEFORE = 'a'.repeat(40)
const REQUESTED_BASE = 'b'.repeat(40)
const ZERO_SHA = '0'.repeat(40)
const temporaryDirs = []

beforeEach(() => {
  vi.stubEnv('ORCA_CI_DISPATCH_BASE', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of temporaryDirs.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function initRepo() {
  const root = mkdtempSync(join(tmpdir(), 'orca-pr-diff-base-'))
  temporaryDirs.push(root)
  git(root, ['init', '--quiet'])
  git(root, ['config', 'user.email', 'pr-diff-base@example.com'])
  git(root, ['config', 'user.name', 'PR Diff Base'])
  return root
}

function commit(root, label) {
  writeFileSync(join(root, 'file.txt'), `${label}\n`)
  git(root, ['add', 'file.txt'])
  git(root, ['commit', '--quiet', '-m', label])
  return git(root, ['rev-parse', 'HEAD'])
}

describe('selectPullRequestDiffBase', () => {
  it('uses the merge ref first parent for pull requests', () => {
    expect(selectPullRequestDiffBase(REQUESTED_BASE, ['base', 'head'], 'pull_request')).toBe('base')
  })

  it('leaves pull request selection unchanged outside a merge ref', () => {
    expect(selectPullRequestDiffBase(REQUESTED_BASE, ['head'], 'pull_request')).toBe(REQUESTED_BASE)
  })

  it('prefers an explicit base for push and manual runs', () => {
    expect(selectPullRequestDiffBase(PUSH_BEFORE, ['parent'], 'push')).toBe(PUSH_BEFORE)
    expect(selectPullRequestDiffBase(PUSH_BEFORE, [], 'push')).toBe(PUSH_BEFORE)
    expect(selectPullRequestDiffBase(PUSH_BEFORE, ['parent'], 'workflow_dispatch')).toBe(
      PUSH_BEFORE
    )
  })

  it('falls back to the first parent only for pushes without a usable base', () => {
    expect(selectPullRequestDiffBase(null, ['parent'], 'push')).toBe('parent')
    expect(selectPullRequestDiffBase('', ['parent'], 'push')).toBe('parent')
    expect(selectPullRequestDiffBase(ZERO_SHA, ['parent'], 'push')).toBe('parent')
    expect(selectPullRequestDiffBase('', ['parent'], 'workflow_dispatch')).toBe('')
  })

  it('returns no base when none can be selected', () => {
    expect(selectPullRequestDiffBase(undefined, [], 'push')).toBeUndefined()
    expect(selectPullRequestDiffBase(ZERO_SHA, [], 'push')).toBeUndefined()
    expect(selectPullRequestDiffBase(undefined, [], 'workflow_dispatch')).toBeUndefined()
    expect(selectPullRequestDiffBase(undefined, ['head'], 'pull_request')).toBeUndefined()
  })
})

describe('resolvePullRequestDiffBase', () => {
  it('keeps push.before across a multi-commit push', () => {
    const root = initRepo()
    const before = commit(root, 'one')
    commit(root, 'two')
    commit(root, 'three')
    expect(resolvePullRequestDiffBase(root, before, 'push')).toBe(before)
  })

  it('uses the explicit ancestor across both feature and CI follow-up commits', () => {
    const root = initRepo()
    const base = commit(root, 'base')
    commit(root, 'feature')
    commit(root, 'CI follow-up')
    expect(resolvePullRequestDiffBase(root, null, 'workflow_dispatch', base)).toBe(base)
    expect(git(root, ['show', `${base}:file.txt`])).toBe('base')
  })

  it('rejects absent, mutable, abbreviated, zero and injected dispatch bases', () => {
    const root = initRepo()
    const base = commit(root, 'base')
    commit(root, 'head')
    for (const value of [
      undefined,
      '',
      'HEAD^',
      'main',
      base.slice(0, 12),
      ZERO_SHA,
      `${base}\n`,
      '--all',
      `$(echo ${base})`
    ]) {
      expect(() => resolvePullRequestDiffBase(root, base, 'workflow_dispatch', value)).toThrow()
    }
  })

  it('rejects HEAD, tags, missing commits, siblings and descendants', () => {
    const root = initRepo()
    const base = commit(root, 'base')
    const head = commit(root, 'head')
    const descendant = commit(root, 'descendant')
    git(root, ['checkout', '--quiet', '--detach', base])
    const sibling = commit(root, 'sibling')
    git(root, ['tag', '-a', 'baseline-tag', '-m', 'tag', base])
    const tag = git(root, ['rev-parse', 'baseline-tag'])
    git(root, ['checkout', '--quiet', '--detach', head])
    const tree = git(root, ['rev-parse', `${base}^{tree}`])
    const blob = git(root, ['rev-parse', `${base}:file.txt`])
    for (const value of [head, descendant, sibling, tag, tree, blob, REQUESTED_BASE]) {
      expect(() => resolvePullRequestDiffBase(root, null, 'workflow_dispatch', value)).toThrow()
    }
  })

  it('uses the first parent of a real merge ref for pull requests', () => {
    const root = initRepo()
    const base = commit(root, 'base')
    git(root, ['checkout', '--quiet', '-b', 'pr'])
    commit(root, 'head')
    git(root, ['checkout', '--quiet', '-'])
    git(root, ['merge', '--quiet', '--no-ff', 'pr', '-m', 'merge pr'])
    expect(resolvePullRequestDiffBase(root, REQUESTED_BASE, 'pull_request')).toBe(base)
  })

  it('ignores a zero push.before', () => {
    const root = initRepo()
    commit(root, 'one')
    const parent = commit(root, 'two')
    commit(root, 'three')
    expect(resolvePullRequestDiffBase(root, ZERO_SHA, 'push')).toBe(parent)
  })

  it('keeps an absent base available to non-CI caller fallbacks', () => {
    const root = initRepo()
    commit(root, 'root')
    expect(resolvePullRequestDiffBase(root, null, 'local')).toBeNull()
  })

  it('throws when no base can be resolved', () => {
    const root = initRepo()
    commit(root, 'root')
    expect(() => resolvePullRequestDiffBase(root, null, 'push')).toThrow(
      /diff base.*(pass|provide|merge ref)/i
    )
  })
})
