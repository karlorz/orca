import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reviewedSource, verifyCheckout } from './fork-linux-validation-admission.mjs'

export function assertSuccessfulGates(gateOutcomes) {
  const requiredGates = [
    'daemonShutdownDescendants',
    'nativeHelperValidation',
    'packageFormats',
    'packageMarkerPayloads',
    'headlessServeSignalShutdown',
    'appImageCliLaunchContract',
    'unpackedCliSmoke',
    'unpackedHangWatchdogSmoke'
  ]
  if (requiredGates.some((name) => gateOutcomes[name] !== 'success')) {
    throw new Error('All required Linux validation gates must report success')
  }
  return gateOutcomes
}

export async function recordLinuxValidationProvenance({
  root = process.cwd(),
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  readCommand = execFileSync
} = {}) {
  verifyCheckout(root, reviewedSource.sha, reviewedSource.tree, readCommand)
  if (
    env.GITHUB_REPOSITORY !== 'karlorz/orca' ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_RUN_ATTEMPT !== '1' ||
    !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID ?? '') ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_WORKFLOW_SHA ?? '') ||
    env.GITHUB_WORKFLOW_SHA !== env.REVIEWED_WORKFLOW_SHA ||
    !/^[0-9a-f]{40}$/.test(env.VALIDATION_WORKFLOW_BLOB ?? '')
  ) {
    throw new Error('Accepted provenance requires admitted workflow and run identities')
  }
  if (platform !== 'linux' || arch !== 'x64') {
    throw new Error('Linux x64 provenance requires the admitted runner architecture')
  }
  const gateOutcomes = assertSuccessfulGates(JSON.parse(env.VALIDATION_GATE_OUTCOMES ?? '{}'))
  const artifactPath = resolve(root, 'dist/orca-linux.AppImage')
  const size = (await stat(artifactPath)).size
  if (size === 0) {
    throw new Error('Accepted AppImage must be nonempty')
  }
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(artifactPath)) {
    digest.update(chunk)
  }
  const sha256 = digest.digest('hex')
  const lockfile = await readFile(resolve(root, 'pnpm-lock.yaml'))
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
  for (const dependency of ['electron', 'electron-builder']) {
    if (
      typeof manifest.devDependencies?.[dependency] !== 'string' ||
      !manifest.devDependencies[dependency]
    ) {
      throw new Error(`Missing packaging toolchain version: ${dependency}`)
    }
  }
  const evidence = {
    repository: env.GITHUB_REPOSITORY,
    source: reviewedSource,
    checkout: { sha: reviewedSource.sha, tree: reviewedSource.tree },
    workflow: {
      sha: env.GITHUB_WORKFLOW_SHA,
      reviewedSha: env.REVIEWED_WORKFLOW_SHA,
      ref: env.GITHUB_WORKFLOW_REF,
      blob: env.VALIDATION_WORKFLOW_BLOB
    },
    run: {
      id: env.GITHUB_RUN_ID,
      attempt: env.GITHUB_RUN_ATTEMPT,
      job: env.GITHUB_JOB,
      event: env.GITHUB_EVENT_NAME,
      url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    },
    runner: {
      os: env.RUNNER_OS,
      arch: env.RUNNER_ARCH,
      image: env.ImageOS,
      imageVersion: env.ImageVersion
    },
    toolchain: {
      node: process.version,
      pnpm: readCommand('pnpm', ['--version'], { encoding: 'utf8', timeout: 30_000 }).trim(),
      electron: manifest.devDependencies.electron,
      electronBuilder: manifest.devDependencies['electron-builder'],
      lockfileSha256: createHash('sha256').update(lockfile).digest('hex')
    },
    artifact: { file: 'orca-linux.AppImage', bytes: size, sha256 },
    packaging: {
      commands: [
        'pnpm exec electron-builder --config config/electron-builder.config.cjs --linux dir --x64 --publish never',
        'node config/scripts/desktop-distribution/linux/package-linux-formats.mjs'
      ],
      formatsBuilt: ['AppImage', 'deb', 'rpm'],
      formatsUploaded: ['AppImage']
    },
    requiredGates: gateOutcomes,
    acceptanceLimit:
      'Created only after preceding required steps and background waits succeed; accept after terminal job success.',
    excludedCoverage: [
      'Windows',
      'macOS',
      'interactive desktop',
      'complete Ubuntu 20.04 desktop acceptance',
      'release signing',
      'installation'
    ],
    createdAt: new Date().toISOString()
  }
  await writeFile(
    resolve(root, 'dist/linux-validation-provenance.json'),
    `${JSON.stringify(evidence, null, 2)}\n`
  )
  await writeFile(resolve(root, 'dist/AppImage-SHA256SUMS.txt'), `${sha256}  orca-linux.AppImage\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await recordLinuxValidationProvenance()
}
