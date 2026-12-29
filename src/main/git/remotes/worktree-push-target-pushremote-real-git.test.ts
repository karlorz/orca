import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { getRemoteFetchRefspecs } from '../refs/fork-remotes/fork-remote-refspec'
import { hasBranchConfigUsingRemote, type GitRemoteExec } from './worktree-push-target-cleanup'
import { migrateForkRemoteRefspecsWithExec } from './worktree-push-target-refspec-migration'
import {
  configureCreatedWorktreePushTargetWithExec,
  restoreUpstreamAfterMaterialize
} from './worktree-push-target-setup'
import {
  doesBranchOwnPushTargetSync,
  resolveDefaultWorktreePushTarget
} from './worktree-push-target-ownership'

const execFileAsync = promisify(execFile)
const tempPaths: string[] = []

afterEach(() => {
  for (const path of tempPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

function createRealGitRepo(prefix: string): {
  repoPath: string
  git: (...args: string[]) => void
  execGit: GitRemoteExec
} {
  const repoPath = mkdtempSync(join(tmpdir(), prefix))
  tempPaths.push(repoPath)
  const env = { ...process.env, HOME: repoPath, GIT_CONFIG_NOSYSTEM: '1' }
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repoPath, env, stdio: 'ignore' })
  }
  const execGit: GitRemoteExec = (args, cwd) => execFileAsync('git', args, { cwd, env })
  git('init', '--quiet')
  return { repoPath, git, execGit }
}

it('treats a remote that only a branch pushRemote points to as still in use', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-pushremote-')
  git('remote', 'add', 'pr-alice', 'https://github.com/alice/orca.git')
  // Git prints this key back lowercased: `branch.alice-fix.pushremote pr-alice`.
  git('config', 'branch.alice-fix.pushRemote', 'pr-alice')

  await expect(
    hasBranchConfigUsingRemote(execGit, repoPath, {
      remoteName: 'pr-alice',
      remoteUrl: 'https://github.com/alice/orca.git'
    })
  ).resolves.toBe(true)

  await migrateForkRemoteRefspecsWithExec(
    repoPath,
    'repo-under-test',
    { getAllWorktreeMeta: () => ({}) },
    execGit
  )
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'pr-alice')).resolves.toEqual([
    '+refs/heads/alice-fix*:refs/remotes/pr-alice/alice-fix*'
  ])
})

it('counts a preserved branch that shares a tag name as existing', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-branch-tag-')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('branch', 'release-2.0')
  git('tag', 'release-2.0')
  git('remote', 'add', 'pr-alice', 'https://github.com/alice/orca.git')
  git('config', 'branch.release-2.0.remote', 'pr-alice')

  await expect(
    hasBranchConfigUsingRemote(
      execGit,
      repoPath,
      { remoteName: 'pr-alice', remoteUrl: 'https://github.com/alice/orca.git' },
      { requireExistingBranch: true }
    )
  ).resolves.toBe(true)
})

it('skips upstream when the PR branch has no tracking ref and sets it when it does', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-pr-head-')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('remote', 'add', 'origin', 'https://github.com/alice/orca.git')
  git('branch', 'topic-2')
  const target = { remoteName: 'origin', branchName: 'topic' }
  const configure = () =>
    configureCreatedWorktreePushTargetWithExec(execGit, repoPath, 'topic-2', target)
  const upstream = async (): Promise<string> => {
    const args = ['for-each-ref', '--format=%(upstream)', 'refs/heads/topic-2']
    return (await execGit(args, repoPath)).stdout.trim()
  }

  await expect(configure()).resolves.toEqual({ remoteName: 'origin', branchName: 'topic' })
  expect(await upstream()).toBe('')
  git('update-ref', 'refs/remotes/origin/topic', 'HEAD')
  await configure()
  expect(await upstream()).toBe('refs/remotes/origin/topic')
})

it('preserves explicit upstream config and rejects a stale fork target on the same local branch', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-preserve-upstream-')
  git('symbolic-ref', 'HEAD', 'refs/heads/main')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('remote', 'add', 'origin', 'https://github.com/owner/app.git')
  git('remote', 'add', 'pr-contributor', 'https://github.com/contributor/app.git')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('update-ref', 'refs/remotes/pr-contributor/main', 'HEAD')
  git('branch', '--set-upstream-to=origin/main', 'main')
  const target = {
    remoteName: 'pr-contributor',
    branchName: 'main',
    localBranchName: 'main',
    remoteUrl: 'https://github.com/contributor/app.git'
  }
  const configPath = join(repoPath, '.git', 'config')
  const before = readFileSync(configPath)

  await restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  expect(readFileSync(configPath)).toEqual(before)
  await expect(resolveDefaultWorktreePushTarget(repoPath, target)).resolves.toEqual({
    pushTarget: undefined,
    currentBranch: 'main'
  })
  expect(
    doesBranchOwnPushTargetSync({
      currentBranch: 'main',
      upstreamName: 'origin/main',
      pushTarget: target
    })
  ).toBe(false)

  git('update-ref', '-d', 'refs/remotes/origin/main')
  await restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  expect(readFileSync(configPath)).toEqual(before)

  git('branch', '--unset-upstream', 'main')
  await restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  const configured = await execGit(['config', '--get', 'branch.main.remote'], repoPath)
  expect(configured.stdout.trim()).toBe('pr-contributor')
  await expect(resolveDefaultWorktreePushTarget(repoPath, target)).resolves.toEqual({
    pushTarget: target,
    currentBranch: 'main'
  })
})
