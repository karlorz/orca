import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { admitValidation } from './fork-mac-validation-admission.mjs'

export const reviewedSource = {
  sha: '8920d49c9736fc2b31ca5783ec225be1f2578f83',
  tree: 'd05c2fef194b00c299d1674881b0d699693844fc',
  pr: '60',
  branch: 'fix/appimage-cli-catalog'
}

export async function admitLinuxValidation(env, readApi) {
  if (
    env.SOURCE_SHA !== reviewedSource.sha ||
    env.SOURCE_TREE !== reviewedSource.tree ||
    env.SOURCE_PR !== reviewedSource.pr ||
    env.SOURCE_BRANCH !== reviewedSource.branch ||
    env.GITHUB_RUN_ATTEMPT !== '1'
  ) {
    throw new Error('This validation admits only the reviewed PR60 source and first attempt')
  }
  const input = await admitValidation(env, readApi, {
    workflowPath: 'fork-linux-validation.yml',
    requireBuildLabel: false
  })
  const commit = await readApi(`repos/karlorz/orca/git/commits/${input.sourceSha}`)
  if (commit.sha !== input.sourceSha || commit.tree?.sha !== reviewedSource.tree) {
    throw new Error('Reviewed source tree mismatch')
  }
  return { ...input, sourceTree: reviewedSource.tree }
}

export function verifyCheckout(root, expectedSha, expectedTree, readGit = execFileSync) {
  const git = (revision) =>
    readGit('git', ['-C', root, 'rev-parse', revision], { encoding: 'utf8' }).trim()
  if (git('HEAD') !== expectedSha || git('HEAD^{tree}') !== expectedTree) {
    throw new Error('Immutable checkout commit or tree mismatch')
  }
}

async function main() {
  const mode = process.argv[2]
  if (mode === 'checkout') {
    verifyCheckout(process.cwd(), reviewedSource.sha, reviewedSource.tree)
    return
  }
  if (mode !== 'admit') {
    throw new Error('Expected admit or checkout mode')
  }
  const trustedSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (trustedSha !== process.env.REVIEWED_WORKFLOW_SHA) {
    throw new Error('Trusted admission checkout mismatch')
  }
  const input = await admitLinuxValidation(process.env, async (endpoint) =>
    JSON.parse(
      execFileSync('gh', ['api', endpoint], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 1024 * 1024
      })
    )
  )
  const evidence = JSON.stringify(input, null, 2)
  console.log(evidence)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Linux exact-source admission\n\n\`\`\`json\n${evidence}\n\`\`\`\n`
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
