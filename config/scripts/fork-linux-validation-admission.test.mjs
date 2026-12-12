import { describe, expect, it } from 'vitest'
import {
  admitLinuxValidation,
  reviewedSource,
  verifyCheckout
} from './fork-linux-validation-admission.mjs'
import { assertSuccessfulGates } from './fork-linux-validation-provenance.mjs'

const workflow = 'b'.repeat(40)
const repository = { full_name: 'karlorz/orca', id: 123, owner: { login: 'karlorz' } }
const env = {
  GITHUB_REPOSITORY: 'karlorz/orca',
  GITHUB_REPOSITORY_ID: '123',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_WORKFLOW_SHA: workflow,
  GITHUB_WORKFLOW_REF:
    'karlorz/orca/.github/workflows/fork-linux-validation.yml@refs/heads/ci/linux-validation',
  REVIEWED_WORKFLOW_SHA: workflow,
  SOURCE_SHA: reviewedSource.sha,
  SOURCE_TREE: reviewedSource.tree,
  SOURCE_PR: reviewedSource.pr,
  SOURCE_BRANCH: reviewedSource.branch
}
function readApi(overrides = {}) {
  const responses = {
    'repos/karlorz/orca': repository,
    'repos/karlorz/orca/branches/ci%2Flinux-validation': {
      name: 'ci/linux-validation',
      commit: { sha: workflow }
    },
    'repos/karlorz/orca/pulls/60': {
      number: 60,
      state: 'open',
      base: { ref: 'fork-main', repo: repository },
      head: { ref: reviewedSource.branch, sha: reviewedSource.sha, repo: repository }
    },
    'repos/karlorz/orca/branches/fix%2Fappimage-cli-catalog': {
      name: reviewedSource.branch,
      commit: { sha: reviewedSource.sha }
    },
    [`repos/karlorz/orca/git/commits/${reviewedSource.sha}`]: {
      sha: reviewedSource.sha,
      tree: { sha: reviewedSource.tree }
    },
    ...overrides
  }
  return async (endpoint) => {
    if (!responses[endpoint]) {
      throw new Error('Unexpected API endpoint')
    }
    return responses[endpoint]
  }
}

describe('Linux validation authority boundary', () => {
  it('admits the exact reviewed PR60 commit and tree independently of workflow source', async () => {
    expect(await admitLinuxValidation(env, readApi())).toMatchObject({
      sourceSha: '8920d49c9736fc2b31ca5783ec225be1f2578f83',
      sourceTree: 'd05c2fef194b00c299d1674881b0d699693844fc',
      workflowSha: workflow,
      pr: '60'
    })
  })
  it.each([
    ['SOURCE_SHA', 'c'.repeat(40)],
    ['SOURCE_TREE', 'd'.repeat(40)],
    ['SOURCE_PR', '61'],
    ['SOURCE_BRANCH', 'fork-main'],
    ['GITHUB_RUN_ATTEMPT', '2'],
    ['REVIEWED_WORKFLOW_SHA', 'c'.repeat(40)],
    ['GITHUB_EVENT_NAME', 'push'],
    [
      'GITHUB_WORKFLOW_REF',
      'karlorz/orca/.github/workflows/fork-mac-validation.yml@refs/heads/ci/linux-validation'
    ]
  ])('rejects changed %s before API access', async (key, value) => {
    let calls = 0
    await expect(
      admitLinuxValidation({ ...env, [key]: value }, async () => {
        calls++
        return repository
      })
    ).rejects.toThrow()
    expect(calls).toBe(0)
  })
  it('rejects a mismatched source tree returned by GitHub', async () => {
    await expect(
      admitLinuxValidation(
        env,
        readApi({
          [`repos/karlorz/orca/git/commits/${reviewedSource.sha}`]: {
            sha: reviewedSource.sha,
            tree: { sha: 'd'.repeat(40) }
          }
        })
      )
    ).rejects.toThrow(/tree/)
  })
  it('rejects source and trusted workflow movement at admission', async () => {
    for (const [endpoint, name] of [
      ['fix%2Fappimage-cli-catalog', reviewedSource.branch],
      ['ci%2Flinux-validation', 'ci/linux-validation']
    ]) {
      await expect(
        admitLinuxValidation(
          env,
          readApi({
            [`repos/karlorz/orca/branches/${endpoint}`]: { name, commit: { sha: 'c'.repeat(40) } }
          })
        )
      ).rejects.toThrow(/changed/)
    }
  })
  it('accepts evidence only when every required gate succeeds', () => {
    const outcomes = {
      daemonShutdownDescendants: 'success',
      nativeHelperValidation: 'success',
      packageFormats: 'success',
      packageMarkerPayloads: 'success',
      headlessServeSignalShutdown: 'success',
      appImageCliLaunchContract: 'success',
      unpackedCliSmoke: 'success',
      unpackedHangWatchdogSmoke: 'success'
    }
    expect(assertSuccessfulGates(outcomes)).toEqual(outcomes)
    for (const key of Object.keys(outcomes)) {
      expect(() => assertSuccessfulGates({ ...outcomes, [key]: 'failure' })).toThrow()
      expect(() => assertSuccessfulGates({ ...outcomes, [key]: 'skipped' })).toThrow()
      expect(() => assertSuccessfulGates({ ...outcomes, [key]: undefined })).toThrow()
    }
  })
  it('rejects an immutable checkout mismatch before candidate commands', () => {
    const readGit = (program, args) => {
      expect(program).toBe('git')
      expect(args.slice(0, 3)).toEqual(['-C', '/source', 'rev-parse'])
      expect(['HEAD', 'HEAD^{tree}']).toContain(args.at(-1))
      return args.at(-1) === 'HEAD' ? `${reviewedSource.sha}\n` : `${reviewedSource.tree}\n`
    }
    expect(() =>
      verifyCheckout('/source', reviewedSource.sha, reviewedSource.tree, readGit)
    ).not.toThrow()
    expect(() => verifyCheckout('/source', workflow, reviewedSource.tree, readGit)).toThrow()
    expect(() => verifyCheckout('/source', reviewedSource.sha, workflow, readGit)).toThrow()
  })
})
