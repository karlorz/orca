import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordLinuxValidationProvenance } from './fork-linux-validation-provenance.mjs'

const source = {
  sha: '8920d49c9736fc2b31ca5783ec225be1f2578f83',
  tree: 'd05c2fef194b00c299d1674881b0d699693844fc',
  pr: '60',
  branch: 'fix/appimage-cli-catalog'
}
const workflow = 'b'.repeat(40)
const workflowBlob = 'e'.repeat(40)
const artifactSha = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const lockfileSha = '3d0abe3e8f9631c12a42e96531a6a0727a4752fb15508ebf30dca059607f498d'
const gates = {
  daemonShutdownDescendants: 'success',
  nativeHelperValidation: 'success',
  packageFormats: 'success',
  packageMarkerPayloads: 'success',
  headlessServeSignalShutdown: 'success',
  appImageCliLaunchContract: 'success',
  unpackedCliSmoke: 'success',
  unpackedHangWatchdogSmoke: 'success'
}
const manifest = {
  devDependencies: { electron: '38.0.0', 'electron-builder': '26.0.0' }
}
const env = {
  GITHUB_REPOSITORY: 'karlorz/orca',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_RUN_ID: '123456',
  GITHUB_WORKFLOW_SHA: workflow,
  REVIEWED_WORKFLOW_SHA: workflow,
  VALIDATION_WORKFLOW_BLOB: workflowBlob,
  VALIDATION_GATE_OUTCOMES: JSON.stringify(gates),
  GITHUB_WORKFLOW_REF:
    'karlorz/orca/.github/workflows/fork-linux-validation.yml@refs/heads/ci/linux-validation',
  GITHUB_JOB: 'linux-validation',
  GITHUB_SERVER_URL: 'https://github.com',
  RUNNER_OS: 'Linux',
  RUNNER_ARCH: 'X64',
  ImageOS: 'ubuntu24',
  ImageVersion: '20251201.1'
}
const roots = []

async function fixture({
  artifact = Buffer.from('abc'),
  lockfile = 'lockfile\n',
  manifestValue = manifest,
  pnpm = '9.0.0\n',
  gitHead = source.sha,
  gitTree = source.tree
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'linux-provenance-'))
  roots.push(root)
  await mkdir(join(root, 'dist'), { recursive: true })
  if (artifact !== null) {
    await writeFile(join(root, 'dist/orca-linux.AppImage'), artifact)
  }
  if (lockfile !== null) {
    await writeFile(join(root, 'pnpm-lock.yaml'), lockfile)
  }
  if (manifestValue !== null) {
    const contents =
      typeof manifestValue === 'string' ? manifestValue : JSON.stringify(manifestValue)
    await writeFile(join(root, 'package.json'), contents)
  }
  const readCommand = (program, args, options) => {
    if (program === 'git') {
      expect(args.slice(0, 3)).toEqual(['-C', root, 'rev-parse'])
      expect(options).toEqual({ encoding: 'utf8' })
      if (args.at(-1) === 'HEAD') {
        return `${gitHead}\n`
      }
      if (args.at(-1) === 'HEAD^{tree}') {
        return `${gitTree}\n`
      }
      throw new Error(`Unexpected git revision: ${args.at(-1)}`)
    }
    if (program === 'pnpm') {
      expect(args).toEqual(['--version'])
      expect(options).toEqual({ encoding: 'utf8', timeout: 30_000 })
      if (pnpm instanceof Error) {
        throw pnpm
      }
      return pnpm
    }
    throw new Error(`Unexpected command: ${program}`)
  }
  return { root, readCommand }
}

function record(fixture, overrides = {}, runtime = {}) {
  return recordLinuxValidationProvenance({
    root: fixture.root,
    env: { ...env, ...overrides },
    platform: 'linux',
    arch: 'x64',
    readCommand: fixture.readCommand,
    ...runtime
  })
}

async function readEvidence(root) {
  return JSON.parse(await readFile(join(root, 'dist/linux-validation-provenance.json'), 'utf8'))
}

async function expectNoAcceptedOutput(root) {
  await expect(readFile(join(root, 'dist/linux-validation-provenance.json'))).rejects.toMatchObject(
    {
      code: 'ENOENT'
    }
  )
  await expect(readFile(join(root, 'dist/AppImage-SHA256SUMS.txt'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Linux validation provenance recording', () => {
  it('records exact known digests and evidence fields', async () => {
    const current = await fixture()
    await record(current)
    const serialized = await readFile(
      join(current.root, 'dist/linux-validation-provenance.json'),
      'utf8'
    )
    const evidence = JSON.parse(serialized)
    expect(serialized).toBe(`${JSON.stringify(evidence, null, 2)}\n`)
    expect(evidence).toEqual({
      repository: 'karlorz/orca',
      source,
      checkout: { sha: source.sha, tree: source.tree },
      workflow: {
        sha: workflow,
        reviewedSha: workflow,
        ref: env.GITHUB_WORKFLOW_REF,
        blob: workflowBlob
      },
      run: {
        id: '123456',
        attempt: '1',
        job: 'linux-validation',
        event: 'workflow_dispatch',
        url: 'https://github.com/karlorz/orca/actions/runs/123456'
      },
      runner: {
        os: 'Linux',
        arch: 'X64',
        image: 'ubuntu24',
        imageVersion: '20251201.1'
      },
      toolchain: {
        node: process.version,
        pnpm: '9.0.0',
        electron: '38.0.0',
        electronBuilder: '26.0.0',
        lockfileSha256: lockfileSha
      },
      artifact: { file: 'orca-linux.AppImage', bytes: 3, sha256: artifactSha },
      packaging: {
        commands: [
          'pnpm exec electron-builder --config config/electron-builder.config.cjs --linux dir --x64 --publish never',
          'node config/scripts/desktop-distribution/linux/package-linux-formats.mjs'
        ],
        formatsBuilt: ['AppImage', 'deb', 'rpm'],
        formatsUploaded: ['AppImage']
      },
      requiredGates: gates,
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
      createdAt: expect.any(String)
    })
    expect(Number.isNaN(Date.parse(evidence.createdAt))).toBe(false)
    expect(evidence.createdAt).toBe(new Date(evidence.createdAt).toISOString())
    expect(await readFile(join(current.root, 'dist/AppImage-SHA256SUMS.txt'), 'utf8')).toBe(
      `${artifactSha}  orca-linux.AppImage\n`
    )
  })

  it('hashes the complete large artifact', async () => {
    const artifact = Buffer.alloc(128 * 1024 + 7, 0x61)
    const expectedSha = '0da59584aea281a3cdb1d4d6a847c26e594998cb6c58ee9668b04178a0aab69c'
    const current = await fixture({ artifact })
    await record(current)
    const evidence = await readEvidence(current.root)
    expect(evidence.artifact).toEqual({
      file: 'orca-linux.AppImage',
      bytes: artifact.length,
      sha256: expectedSha
    })
    expect(evidence.toolchain.lockfileSha256).toBe(lockfileSha)
  })

  it.each([
    ['repository', { GITHUB_REPOSITORY: 'someone/else' }],
    ['event', { GITHUB_EVENT_NAME: 'push' }],
    ['attempt', { GITHUB_RUN_ATTEMPT: '2' }],
    ['run id', { GITHUB_RUN_ID: 'abc' }],
    ['workflow sha', { GITHUB_WORKFLOW_SHA: 'c'.repeat(40) }],
    ['reviewed workflow sha', { REVIEWED_WORKFLOW_SHA: 'c'.repeat(40) }],
    ['workflow blob', { VALIDATION_WORKFLOW_BLOB: 'not-a-sha' }]
  ])('rejects a wrong %s before writing accepted evidence', async (_label, overrides) => {
    const current = await fixture()
    await expect(record(current, overrides)).rejects.toThrow(
      'Accepted provenance requires admitted workflow and run identities'
    )
    await expectNoAcceptedOutput(current.root)
  })

  it.each([
    ['HEAD', { gitHead: 'c'.repeat(40) }],
    ['tree', { gitTree: 'd'.repeat(40) }]
  ])('rejects an actual adapter %s mismatch', async (_label, overrides) => {
    const current = await fixture(overrides)
    await expect(record(current)).rejects.toThrow(/Immutable checkout commit or tree mismatch/)
    await expectNoAcceptedOutput(current.root)
  })

  it.each([
    ['platform', { platform: 'darwin' }],
    ['arch', { arch: 'arm64' }]
  ])('rejects a %s mismatch', async (_label, runtime) => {
    const current = await fixture()
    await expect(record(current, {}, runtime)).rejects.toThrow(/runner architecture/)
    await expectNoAcceptedOutput(current.root)
  })

  it.each([
    ['absent', undefined],
    ['missing', JSON.stringify({ ...gates, daemonShutdownDescendants: undefined })],
    ['skipped', JSON.stringify({ ...gates, nativeHelperValidation: 'skipped' })],
    ['failed', JSON.stringify({ ...gates, packageFormats: 'failure' })]
  ])('rejects %s gate outcomes', async (_label, outcomes) => {
    const current = await fixture()
    await expect(record(current, { VALIDATION_GATE_OUTCOMES: outcomes })).rejects.toThrow(
      'All required Linux validation gates must report success'
    )
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects malformed gate JSON', async () => {
    const current = await fixture()
    await expect(record(current, { VALIDATION_GATE_OUTCOMES: '{' })).rejects.toThrow(SyntaxError)
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects a missing artifact', async () => {
    const current = await fixture({ artifact: null })
    await expect(record(current)).rejects.toMatchObject({ code: 'ENOENT' })
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects an empty artifact', async () => {
    const current = await fixture({ artifact: Buffer.alloc(0) })
    await expect(record(current)).rejects.toThrow('Accepted AppImage must be nonempty')
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects a missing lockfile', async () => {
    const current = await fixture({ lockfile: null })
    await expect(record(current)).rejects.toMatchObject({ code: 'ENOENT' })
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects a missing manifest', async () => {
    const current = await fixture({ manifestValue: null })
    await expect(record(current)).rejects.toMatchObject({ code: 'ENOENT' })
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects malformed manifest JSON', async () => {
    const current = await fixture({ manifestValue: '{' })
    await expect(record(current)).rejects.toThrow(SyntaxError)
    await expectNoAcceptedOutput(current.root)
  })

  it.each([
    ['missing', { electron: '38.0.0' }],
    ['non-string', { electron: '38.0.0', 'electron-builder': 1 }],
    ['empty', { electron: '38.0.0', 'electron-builder': '' }]
  ])('rejects a %s packaging dependency', async (_label, devDependencies) => {
    const current = await fixture({ manifestValue: { devDependencies } })
    await expect(record(current)).rejects.toThrow(
      'Missing packaging toolchain version: electron-builder'
    )
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects a missing Electron version', async () => {
    const current = await fixture({
      manifestValue: { devDependencies: { 'electron-builder': '26.0.0' } }
    })
    await expect(record(current)).rejects.toThrow('Missing packaging toolchain version: electron')
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects a failing pnpm command', async () => {
    const current = await fixture({ pnpm: new Error('pnpm unavailable') })
    await expect(record(current)).rejects.toThrow('pnpm unavailable')
    await expectNoAcceptedOutput(current.root)
  })

  it('rejects a failed evidence write before creating a checksum', async () => {
    const current = await fixture()
    await mkdir(join(current.root, 'dist/linux-validation-provenance.json'))
    await expect(record(current)).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(
      readFile(join(current.root, 'dist/AppImage-SHA256SUMS.txt'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves the sequential evidence JSON when checksum output fails', async () => {
    const current = await fixture()
    await mkdir(join(current.root, 'dist/AppImage-SHA256SUMS.txt'))
    await expect(record(current)).rejects.toMatchObject({ code: 'EISDIR' })
    const evidence = await readEvidence(current.root)
    expect(evidence.artifact.sha256).toBe(artifactSha)
    const checksumPath = await stat(join(current.root, 'dist/AppImage-SHA256SUMS.txt'))
    expect(checksumPath.isDirectory()).toBe(true)
  })
})
