import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export function selectPullRequestDiffBase(requestedBase, headParents, eventName) {
  if (eventName === 'pull_request' && headParents.length >= 2) {
    return headParents[0]
  }
  if (eventName === 'push') {
    return requestedBase && !/^0+$/.test(requestedBase) ? requestedBase : headParents[0]
  }
  return requestedBase
}

function resolveDispatchDiffBase(root, requestedBase) {
  if (
    typeof requestedBase !== 'string' ||
    requestedBase.length !== 40 ||
    !/^[0-9a-f]+$/.test(requestedBase)
  ) {
    throw new Error('Dispatch diff base must be a full lowercase 40-character commit SHA.')
  }
  const git = (args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  const commit = git(['rev-parse', '--verify', `${requestedBase}^{commit}`])
  if (commit !== requestedBase || commit === git(['rev-parse', 'HEAD'])) {
    throw new Error('Dispatch diff base must identify a commit preceding HEAD.')
  }
  git(['merge-base', '--is-ancestor', commit, 'HEAD'])
  return commit
}

export function resolvePullRequestDiffBase(
  root,
  requestedBase,
  eventName = process.env.GITHUB_EVENT_NAME,
  dispatchBase = process.env.ORCA_CI_DISPATCH_BASE
) {
  if (eventName === 'workflow_dispatch') {
    return resolveDispatchDiffBase(root, dispatchBase)
  }
  const [, ...headParents] = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  })
    .trim()
    .split(/\s+/)
  const resolved = selectPullRequestDiffBase(requestedBase, headParents, eventName)
  if (!resolved && eventName === 'push') {
    throw new Error('No diff base: provide a base SHA or check out a commit with its first parent.')
  }
  return resolved
}

// PR merge refs use their first parent; manual runs require an immutable ancestor.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const resolved = resolvePullRequestDiffBase(process.cwd(), process.argv[2])
  if (!resolved) {
    throw new Error('No diff base: pass the pull request base SHA, or run on a merge ref.')
  }
  process.stdout.write(`${resolved}\n`)
}
