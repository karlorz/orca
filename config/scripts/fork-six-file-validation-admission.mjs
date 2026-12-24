import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const EXPECTED_BASE = '515eed1833b99f5f13bcf74b36e9015b1298bec4'
const EXPECTED_PATCH = '6ace8dc5e09f31743dcabc74c5d586af3a63c903df9aae8a71b18ea3c5f79ae3'
const EXPECTED_REPOSITORY = 'karlorz/orca'
const EXPECTED_REF = 'refs/heads/orca-main/item152-control-v1'
const CONTROL_MANIFEST_PATH = 'config/scripts/fork-six-file-validation-control.json'
const SOURCE_FILES = [
  'package.json',
  'src/main/native-chat/agent-session-wire/structured-agent-session-startup-reconcile-failure.test.ts',
  'src/renderer/src/components/automations/AutomationEditorSettingsSidebar.test.tsx',
  'src/renderer/src/components/automations/AutomationRunDetailsPage.test.tsx',
  'src/renderer/src/lib/agent-session/resume/agent-resume-launch-target.test.ts',
  'tests/e2e/remote/wsl-hosts/wsl-golden-stub-agent.ts'
]
const CONTROL_FILES = [
  '.github/workflows/pr.yml',
  'config/scripts/fork-six-file-validation-admission.mjs',
  CONTROL_MANIFEST_PATH
]
const EXPECTED_REMOTE_ACTIONS = {
  'actions/checkout@v6': 'd23441a48e516b6c34aea4fa41551a30e30af803',
  'actions/setup-node@v6': '249970729cb0ef3589644e2896645e5dc5ba9c38',
  'actions/upload-artifact@v7': 'cf430e030ddbb5b0abf93d22962f4752f3646cd9',
  'oven-sh/setup-bun@v2.2.0': '0c5077e51419868618aeaa5fe8019c62421857d6'
}
const EXPECTED_GRAPH = {
  direct_jobs: 8,
  maximum_parallel_jobs: 7,
  matrix: false,
  reusable_workflows: false,
  run_attempts: 1,
  workflow_concurrency: 'bounded-six-file-${{ inputs.source_sha }}',
  cancel_in_progress: false,
  quality_fetch_depth: 0,
  static_sequential_full_scan: true,
  base_history_guard: true,
  timeouts_minutes: {
    admit: 5,
    static: 180,
    quality: 60,
    typecheck: 60,
    ratchets: 60,
    dependency: 30,
    'targeted-unit': 60,
    wsl: 50
  },
  nominal_timeout_sum_minutes: 505,
  billing_cap_verified: false
}
const EXPECTED_ARTIFACTS = {
  wsl_participation_retention_days: 3,
  wsl_failure_traces_retention_days: 7,
  cache_save_steps: 0,
  secrets: false,
  public_run_logs: true,
  tokens_or_prompts_in_evidence: false
}
const EXPECTED_ACTION_TRIGGER = {
  event: 'workflow_dispatch',
  workflow_id: 342513036,
  workflow_path: '.github/workflows/pr.yml',
  workflow_ref: 'refs/heads/orca-main/item152-control-v1',
  dispatch_ref: 'orca-main/item152-control-v1',
  expected_head_branch: 'orca-main/item152-control-v1',
  expected_head_sha: 'CONTROL_SHA',
  expected_github_workflow_sha: 'CONTROL_SHA',
  expected_run_attempt: 1,
  prior_branch_dispatch_run: 51327466722,
  required_inputs: [
    'base_sha',
    'source_sha',
    'source_tree',
    'control_sha',
    'control_tree',
    'workflow_file_sha256',
    'admission_file_sha256',
    'control_manifest_sha256'
  ]
}
const SHA = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/

function required(name, pattern) {
  const value = process.env[name]
  if (!value || !pattern.test(value)) throw new Error(`${name} is missing or malformed`)
  return value
}

function requireLiteral(name, expected) {
  const actual = process.env[name]
  if (actual !== expected) throw new Error(`${name} does not match the approved value`)
}

function requireDeep(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`${label} does not match the approved declaration`)
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function main() {
  requireLiteral('GITHUB_REPOSITORY', EXPECTED_REPOSITORY)
  requireLiteral('GITHUB_EVENT_NAME', 'workflow_dispatch')
  requireLiteral('GITHUB_RUN_ATTEMPT', '1')
  requireLiteral('GITHUB_REF', EXPECTED_REF)

  const base = required('BASE_SHA', SHA)
  if (base !== EXPECTED_BASE) throw new Error('BASE_SHA is not the approved parent')
  const source = required('SOURCE_SHA', SHA)
  const sourceTree = required('SOURCE_TREE', SHA)
  const control = required('CONTROL_SHA', SHA)
  const controlTree = required('CONTROL_TREE', SHA)
  const workflowFileHash = required('WORKFLOW_FILE_SHA256', SHA256)
  const admissionFileHash = required('ADMISSION_FILE_SHA256', SHA256)
  const controlManifestHash = required('CONTROL_MANIFEST_SHA256', SHA256)
  const expectedPatch = required('SOURCE_PATCH_SHA256', SHA256)
  if (expectedPatch !== EXPECTED_PATCH) throw new Error('SOURCE_PATCH_SHA256 is not the retained patch')
  const workflowSha = required('GITHUB_WORKFLOW_SHA', SHA)
  if (workflowSha !== control) throw new Error('github.workflow_sha is not the reviewed control commit')
  const output = process.env.GITHUB_OUTPUT
  if (!output) throw new Error('GITHUB_OUTPUT is required')

  const temp = mkdtempSync(join(tmpdir(), 'orca-six-file-admission-'))
  const git = (args) => execFileSync('git', args, {
    cwd: temp,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  }).trim()
  const raw = (args) => execFileSync('git', args, {
    cwd: temp,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  const commitTree = (sha) => git(['rev-parse', `${sha}^{tree}`])
  const onlyParent = (sha) => {
    const parents = git(['cat-file', '-p', sha]).split('\n')
      .filter((line) => line.startsWith('parent '))
      .map((line) => line.slice('parent '.length))
    if (parents.length !== 1 || parents[0] !== base) {
      throw new Error(`${sha} does not have exactly the approved parent`)
    }
  }
  const changedFiles = (sha) => git([
    'diff', '--name-only', '--no-renames', '--no-color', '--no-ext-diff', base, sha
  ]).split('\n').filter(Boolean).sort()

  try {
    git(['init', '--quiet'])
    git(['remote', 'add', 'origin', 'https://github.com/karlorz/orca.git'])
    git(['fetch', '--no-tags', '--depth=2', 'origin', base, source, control])

    if (git(['rev-parse', '--verify', `${source}^{commit}`]) !== source) {
      throw new Error('SOURCE_SHA is not an exact commit')
    }
    if (git(['rev-parse', '--verify', `${control}^{commit}`]) !== control) {
      throw new Error('CONTROL_SHA is not an exact commit')
    }
    if (commitTree(source) !== sourceTree) throw new Error('SOURCE_TREE mismatch')
    if (commitTree(control) !== controlTree) throw new Error('CONTROL_TREE mismatch')
    onlyParent(source)
    onlyParent(control)

    const sourceFiles = changedFiles(source)
    const expectedSourceFiles = [...SOURCE_FILES].sort()
    if (JSON.stringify(sourceFiles) !== JSON.stringify(expectedSourceFiles)) {
      throw new Error('Source commit paths differ from the six-file snapshot')
    }
    const controlFiles = changedFiles(control)
    const expectedControlFiles = [...CONTROL_FILES].sort()
    if (JSON.stringify(controlFiles) !== JSON.stringify(expectedControlFiles)) {
      throw new Error('Control commit paths differ from the approved three-file control snapshot')
    }

    const patch = raw([
      '-c', 'core.abbrev=11', 'diff', '--no-renames', '--no-color', '--no-ext-diff',
      base, source, '--', ...SOURCE_FILES
    ])
    if (sha256(patch) !== expectedPatch) throw new Error('Source patch SHA-256 mismatch')

    const manifestBytes = raw(['show', `${control}:${CONTROL_MANIFEST_PATH}`])
    if (sha256(manifestBytes) !== controlManifestHash) throw new Error('Control manifest SHA-256 mismatch')
    let manifest
    try {
      manifest = JSON.parse(manifestBytes)
    } catch {
      throw new Error('Control manifest is not valid JSON')
    }
    if (manifest.schema !== 1) throw new Error('Unsupported control manifest schema')
    if (manifest.repository !== EXPECTED_REPOSITORY) throw new Error('Control manifest repository mismatch')
    if (manifest.base_sha !== base || manifest.expected_parent_sha !== base) {
      throw new Error('Control manifest base mismatch')
    }
    if (manifest.control_branch !== 'orca-main/item152-control-v1') {
      throw new Error('Control manifest branch mismatch')
    }
    requireDeep(manifest.expected_control_paths, CONTROL_FILES, 'Control manifest paths')
    requireDeep(manifest.remote_actions, EXPECTED_REMOTE_ACTIONS, 'Remote action pins')
    requireDeep(manifest.graph, EXPECTED_GRAPH, 'Workflow graph')
    requireDeep(manifest.artifacts, EXPECTED_ARTIFACTS, 'Artifact limits')
    requireDeep(manifest.action_trigger, EXPECTED_ACTION_TRIGGER, 'Action trigger identity')
    if (manifest.control_manifest?.path !== CONTROL_MANIFEST_PATH) {
      throw new Error('Control manifest self path mismatch')
    }
    if (
      manifest.workflow?.id !== 342513036 ||
      manifest.workflow?.path !== '.github/workflows/pr.yml' ||
      manifest.workflow?.dispatch_ref !== 'orca-main/item152-control-v1' ||
      manifest.workflow?.sha256 !== workflowFileHash
    ) {
      throw new Error('Workflow declaration mismatch')
    }
    if (
      manifest.admission_helper?.path !== 'config/scripts/fork-six-file-validation-admission.mjs' ||
      manifest.admission_helper?.sha256 !== admissionFileHash
    ) {
      throw new Error('Admission helper declaration mismatch')
    }

    const workflowHash = sha256(raw(['show', `${control}:.github/workflows/pr.yml`]))
    if (workflowHash !== workflowFileHash) throw new Error('Workflow file SHA-256 mismatch')
    const admissionHash = sha256(raw(['show', `${control}:config/scripts/fork-six-file-validation-admission.mjs`]))
    if (admissionHash !== admissionFileHash) throw new Error('Admission helper SHA-256 mismatch')

    appendFileSync(output, `source_sha=${source}\nsource_tree=${sourceTree}\ncontrol_sha=${control}\ncontrol_tree=${controlTree}\n`)
    console.log(JSON.stringify({
      admitted: true,
      repository: EXPECTED_REPOSITORY,
      base,
      source,
      sourceTree,
      control,
      controlTree,
      sourceFiles,
      controlFiles,
      sourcePatchSha256: expectedPatch,
      workflowFileSha256: workflowFileHash,
      admissionFileSha256: admissionHash,
      controlManifestSha256: controlManifestHash,
      graph: manifest.graph,
      artifacts: manifest.artifacts
    }))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  console.error(`Admission failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
