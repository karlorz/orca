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

async function main() {
  verifyCheckout(process.cwd(), reviewedSource.sha, reviewedSource.tree)
  if (
    process.env.GITHUB_REPOSITORY !== 'karlorz/orca' ||
    process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    process.env.GITHUB_RUN_ATTEMPT !== '1' ||
    !/^[1-9]\d*$/.test(process.env.GITHUB_RUN_ID ?? '') ||
    !/^[0-9a-f]{40}$/.test(process.env.GITHUB_WORKFLOW_SHA ?? '') ||
    process.env.GITHUB_WORKFLOW_SHA !== process.env.REVIEWED_WORKFLOW_SHA ||
    !/^[0-9a-f]{40}$/.test(process.env.VALIDATION_WORKFLOW_BLOB ?? '')
  ) {
    throw new Error('Accepted provenance requires admitted workflow and run identities')
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('Linux x64 provenance requires the admitted runner architecture')
  }
  const gateOutcomes = assertSuccessfulGates(
    JSON.parse(process.env.VALIDATION_GATE_OUTCOMES ?? '{}')
  )
  const file = 'dist/orca-linux.AppImage'
  const size = (await stat(file)).size
  if (size === 0) {
    throw new Error('Accepted AppImage must be nonempty')
  }
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) {
    digest.update(chunk)
  }
  const sha256 = digest.digest('hex')
  const lockfile = await readFile('pnpm-lock.yaml')
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  for (const dependency of ['electron', 'electron-builder']) {
    if (
      typeof manifest.devDependencies?.[dependency] !== 'string' ||
      !manifest.devDependencies[dependency]
    ) {
      throw new Error(`Missing packaging toolchain version: ${dependency}`)
    }
  }
  const evidence = {
    repository: process.env.GITHUB_REPOSITORY,
    source: reviewedSource,
    checkout: { sha: reviewedSource.sha, tree: reviewedSource.tree },
    workflow: {
      sha: process.env.GITHUB_WORKFLOW_SHA,
      reviewedSha: process.env.REVIEWED_WORKFLOW_SHA,
      ref: process.env.GITHUB_WORKFLOW_REF,
      blob: process.env.VALIDATION_WORKFLOW_BLOB
    },
    run: {
      id: process.env.GITHUB_RUN_ID,
      attempt: process.env.GITHUB_RUN_ATTEMPT,
      job: process.env.GITHUB_JOB,
      event: process.env.GITHUB_EVENT_NAME,
      url: `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    },
    runner: {
      os: process.env.RUNNER_OS,
      arch: process.env.RUNNER_ARCH,
      image: process.env.ImageOS,
      imageVersion: process.env.ImageVersion
    },
    toolchain: {
      node: process.version,
      pnpm: execFileSync('pnpm', ['--version'], { encoding: 'utf8', timeout: 30_000 }).trim(),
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
  await writeFile('dist/linux-validation-provenance.json', `${JSON.stringify(evidence, null, 2)}\n`)
  await writeFile('dist/AppImage-SHA256SUMS.txt', `${sha256}  orca-linux.AppImage\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
