import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const EXPECTED_BASE = '515eed1833b99f5f13bcf74b36e9015b1298bec4'
const EXPECTED_PREVIOUS_CANDIDATE = '599edd0282913a354ccf20016fc492e77a05ff51'
const EXPECTED_SIX_FILE_SOURCE = 'b429e72cc3e0cadd1306246b87be48d2a0fcbb4a'
const EXPECTED_SIX_FILE_TREE = '3a3711df875f6a9dc6b8b45a68b40b3ea2f07fef'
const EXPECTED_SIX_FILE_PATCH = '6ace8dc5e09f31743dcabc74c5d586af3a63c903df9aae8a71b18ea3c5f79ae3'
const EXPECTED_CANDIDATE_PATCH = '03553358c4305f61d7492ae0d11b3f7c90e3ee4e64870210644c55143ff616ed'
const EXPECTED_REPOSITORY = 'karlorz/orca'
const EXPECTED_REF = 'refs/heads/orca-main/item181-claude-codex-control-v4'
const CONTROL_MANIFEST_PATH = 'config/scripts/fork-beforecancel-validation-control.json'
const WORKFLOW_PATH = '.github/workflows/pr.yml'
const ADMISSION_PATH = 'config/scripts/fork-beforecancel-validation-admission.mjs'
const SOURCE_FILES = [
  'package.json',
  'src/main/native-chat/agent-session-wire/structured-agent-session-startup-reconcile-failure.test.ts',
  'src/renderer/src/components/automations/AutomationEditorSettingsSidebar.test.tsx',
  'src/renderer/src/components/automations/AutomationRunDetailsPage.test.tsx',
  'src/renderer/src/lib/agent-session/resume/agent-resume-launch-target.test.ts',
  'tests/e2e/remote/wsl-hosts/wsl-golden-stub-agent.ts'
].sort()
const CANDIDATE_FILES = [
  ...SOURCE_FILES,
  'src/main/acp/session/acp-control-binding.ts',
  'src/main/acp/session/acp-structured-session-adapter.ts',
  'src/main/ipc/wsl/wsl-drive-unc-conversion-handlers.ts',
  'src/main/native-chat/agent-session-wire/operations/structured-agent-session-chat-stop.ts',
  'src/main/native-chat/agent-session-wire/operations/structured-agent-session-turns-cancel.ts',
  'src/main/pi/rpc/rpc-session-adapter.ts',
  'src/main/claude/structured/journal/claude-structured-journal-prompts.test.ts',
  'src/main/claude/structured/journal/claude-structured-prompt-ownership.ts',
  'src/main/claude/structured/turns/claude-structured-control-actions.ts',
  'src/main/codex/structured/prompts/codex-structured-prompt-ownership.ts',
  'src/main/codex/structured/turns/codex-structured-goal-stop.test.ts',
  'src/main/codex/structured/turns/codex-structured-goal-stop.ts',
  'src/main/codex/structured/turns/codex-structured-turn-open-wait.ts',
].sort()
const DELTA_FROM_SIX_FILE = [
  'src/main/acp/session/acp-control-binding.ts',
  'src/main/acp/session/acp-structured-session-adapter.ts',
  'src/main/ipc/wsl/wsl-drive-unc-conversion-handlers.ts',
  'src/main/native-chat/agent-session-wire/operations/structured-agent-session-chat-stop.ts',
  'src/main/native-chat/agent-session-wire/operations/structured-agent-session-turns-cancel.ts',
  'src/main/pi/rpc/rpc-session-adapter.ts',
  'src/main/claude/structured/journal/claude-structured-journal-prompts.test.ts',
  'src/main/claude/structured/journal/claude-structured-prompt-ownership.ts',
  'src/main/claude/structured/turns/claude-structured-control-actions.ts',
  'src/main/codex/structured/prompts/codex-structured-prompt-ownership.ts',
  'src/main/codex/structured/turns/codex-structured-goal-stop.test.ts',
  'src/main/codex/structured/turns/codex-structured-goal-stop.ts',
  'src/main/codex/structured/turns/codex-structured-turn-open-wait.ts',
].sort()
const CONTROL_FILES = [WORKFLOW_PATH, ADMISSION_PATH, CONTROL_MANIFEST_PATH].sort()
const EXPECTED_REMOTE_ACTIONS = {
  'actions/checkout@v6': 'd23441a48e516b6c34aea4fa41551a30e30af803',
  'actions/setup-node@v6': '249970729cb0ef3589644e2896645e5dc5ba9c38',
  'actions/upload-artifact@v7': 'cf430e030ddbb5b0abf93d22962f4752f3646cd9',
  'oven-sh/setup-bun@v2.2.0': '0c5077e51419868618aeaa5fe8019c62421857d6'
}
const EXPECTED_GRAPH = {
  direct_jobs: 2,
  maximum_parallel_jobs: 1,
  matrix: false,
  reusable_workflows: false,
  run_attempts: 1,
  workflow_concurrency: 'beforecancel-bound-${{ inputs.source_sha }}',
  cancel_in_progress: false,
  timeouts_minutes: { admit: 5, regression: 45 },
  nominal_timeout_sum_minutes: 50,
  billing_cap_verified: false
}
const EXPECTED_ARTIFACTS = {
  vitest_log_retention_days: 3,
  cache_save_steps: 0,
  secrets: false,
  public_run_logs: true,
  tokens_or_prompts_in_evidence: false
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

function assertWorkflowGraph(text) {
  if (/\b(workflow_call|workflow_run):/.test(text)) {
    throw new Error('Workflow has a forbidden trigger')
  }
  if (/\bstrategy:/.test(text) || /\bmatrix:/.test(text)) {
    throw new Error('Workflow declares a matrix or strategy')
  }
  if (!/^  push:\n    branches: \[\]$/m.test(text) || !/^  pull_request:\n    branches: \[\]$/m.test(text)) throw new Error('Push and pull_request triggers must be disabled')
  if (!/cancel-in-progress:\s*false/.test(text)) {
    throw new Error('Workflow does not pin cancel-in-progress false')
  }
  const jobsSection = text.split(/^jobs:\s*$/m)[1]
  if (!jobsSection) throw new Error('Workflow has no jobs section')
  const jobs = [...jobsSection.matchAll(/^ {2}([A-Za-z0-9_-]+):$/gm)].map((match) => match[1])
  if (!isDeepStrictEqual(jobs, ['admit', 'regression'])) {
    throw new Error(`Workflow jobs are not admit then regression: ${jobs.join(',')}`)
  }
  if (!/needs:\s*admit/.test(text)) throw new Error('Regression does not need admit')
  if (!/timeout-minutes:\s*5/.test(text) || !/timeout-minutes:\s*45/.test(text)) {
    throw new Error('Workflow timeouts are not 5 then 45')
  }
  for (const [uses, pin] of Object.entries(EXPECTED_REMOTE_ACTIONS)) {
    if (!text.includes(pin)) throw new Error(`Workflow missing pinned ${uses}`)
  }
}

function main() {
  requireLiteral('GITHUB_REPOSITORY', EXPECTED_REPOSITORY)
  requireLiteral('GITHUB_EVENT_NAME', 'workflow_dispatch')
  requireLiteral('GITHUB_RUN_ATTEMPT', '1')
  requireLiteral('GITHUB_REF', EXPECTED_REF)

  const base = required('BASE_SHA', SHA)
  if (base !== EXPECTED_BASE) throw new Error('BASE_SHA is not the approved BASE')
  const sixFile = required('SIX_FILE_SOURCE_SHA', SHA)
  if (sixFile !== EXPECTED_SIX_FILE_SOURCE) throw new Error('SIX_FILE_SOURCE_SHA is not the immutable six-file SOURCE')
  const sixFileTree = required('SIX_FILE_SOURCE_TREE', SHA)
  if (sixFileTree !== EXPECTED_SIX_FILE_TREE) throw new Error('SIX_FILE_SOURCE_TREE mismatch')
  const candidate = required('SOURCE_SHA', SHA)
  const candidateTree = required('SOURCE_TREE', SHA)
  const control = required('CONTROL_SHA', SHA)
  const controlTree = required('CONTROL_TREE', SHA)
  const workflowFileHash = required('WORKFLOW_FILE_SHA256', SHA256)
  const admissionFileHash = required('ADMISSION_FILE_SHA256', SHA256)
  const controlManifestHash = required('CONTROL_MANIFEST_SHA256', SHA256)
  const sixFilePatch = required('SIX_FILE_PATCH_SHA256', SHA256)
  if (sixFilePatch !== EXPECTED_SIX_FILE_PATCH) throw new Error('SIX_FILE_PATCH_SHA256 is not the retained six-file patch')
  const candidatePatch = required('CANDIDATE_PATCH_SHA256', SHA256)
  if (candidatePatch !== EXPECTED_CANDIDATE_PATCH) throw new Error('CANDIDATE_PATCH_SHA256 is not the pinned 19-path digest')
  const workflowSha = required('GITHUB_WORKFLOW_SHA', SHA)
  if (workflowSha !== control) throw new Error('github.workflow_sha is not the reviewed control commit')
  const output = process.env.GITHUB_OUTPUT
  if (!output) throw new Error('GITHUB_OUTPUT is required')

  const temp = mkdtempSync(join(tmpdir(), 'orca-beforecancel-admission-'))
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
  const onlyParent = (sha, expected) => {
    const parents = git(['cat-file', '-p', sha]).split('\n')
      .filter((line) => line.startsWith('parent '))
      .map((line) => line.slice('parent '.length))
    if (parents.length !== 1 || parents[0] !== expected) {
      throw new Error(`${sha} does not have exactly parent ${expected}`)
    }
  }
  const changedFiles = (from, to) => git([
    'diff', '--name-only', '--no-renames', '--no-color', '--no-ext-diff', from, to
  ]).split('\n').filter(Boolean).sort()

  try {
    git(['init', '--quiet'])
    git(['remote', 'add', 'origin', 'https://github.com/karlorz/orca.git'])
    git(['fetch', '--no-tags', 'origin', base, sixFile, EXPECTED_PREVIOUS_CANDIDATE, candidate, control])

    if (git(['rev-parse', '--verify', `${sixFile}^{commit}`]) !== sixFile) {
      throw new Error('SIX_FILE_SOURCE_SHA is not an exact commit')
    }
    if (git(['rev-parse', '--verify', `${candidate}^{commit}`]) !== candidate) {
      throw new Error('SOURCE_SHA is not an exact candidate commit')
    }
    if (git(['rev-parse', '--verify', `${control}^{commit}`]) !== control) {
      throw new Error('CONTROL_SHA is not an exact commit')
    }
    if (commitTree(sixFile) !== sixFileTree) throw new Error('SIX_FILE_SOURCE_TREE mismatch')
    if (commitTree(candidate) !== candidateTree) throw new Error('SOURCE_TREE mismatch')
    if (commitTree(control) !== controlTree) throw new Error('CONTROL_TREE mismatch')
    onlyParent(sixFile, base)
    onlyParent(EXPECTED_PREVIOUS_CANDIDATE, sixFile)
    onlyParent(candidate, EXPECTED_PREVIOUS_CANDIDATE)
    onlyParent(control, base)

    if (JSON.stringify(changedFiles(base, sixFile)) !== JSON.stringify(SOURCE_FILES)) {
      throw new Error('Six-file SOURCE vs BASE paths differ')
    }
    if (JSON.stringify(changedFiles(base, candidate)) !== JSON.stringify(CANDIDATE_FILES)) {
      throw new Error('Candidate vs BASE paths differ from the 19-path snapshot')
    }
    if (JSON.stringify(changedFiles(sixFile, candidate)) !== JSON.stringify(DELTA_FROM_SIX_FILE)) {
      throw new Error('Candidate vs six-file SOURCE is not the exact 13-path delta')
    }
    if (JSON.stringify(changedFiles(base, control)) !== JSON.stringify(CONTROL_FILES)) {
      throw new Error('Control vs BASE paths differ from the three-file control snapshot')
    }

    const sixPatch = raw([
      '-c', 'core.abbrev=11', 'diff', '--no-renames', '--no-color', '--no-ext-diff',
      base, sixFile, '--', ...SOURCE_FILES
    ])
    if (sha256(sixPatch) !== sixFilePatch) throw new Error('Six-file patch SHA-256 mismatch')
    const elevenPatch = raw([
      '-c', 'core.abbrev=11', 'diff', '--no-renames', '--no-color', '--no-ext-diff',
      base, candidate, '--', ...CANDIDATE_FILES
    ])
    if (sha256(elevenPatch) !== candidatePatch) throw new Error('Candidate 19-path patch SHA-256 mismatch')

    const workflowBytes = raw(['show', `${control}:${WORKFLOW_PATH}`])
    if (sha256(workflowBytes) !== workflowFileHash) throw new Error('Workflow file SHA-256 mismatch')
    assertWorkflowGraph(workflowBytes)
    const admissionBytes = raw(['show', `${control}:${ADMISSION_PATH}`])
    if (sha256(admissionBytes) !== admissionFileHash) throw new Error('Admission helper SHA-256 mismatch')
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
    if (manifest.base_sha !== base || manifest.six_file_source_sha !== sixFile) {
      throw new Error('Control manifest BASE/SOURCE mismatch')
    }
    if (manifest.control_branch !== 'orca-main/item181-claude-codex-control-v4') {
      throw new Error('Control manifest branch mismatch')
    }
    if (
      Object.hasOwn(manifest, 'control_sha') ||
      Object.hasOwn(manifest, 'control_tree') ||
      Object.hasOwn(manifest, 'candidate_sha') ||
      Object.hasOwn(manifest, 'candidate_tree')
    ) {
      throw new Error('Tracked manifest must not embed candidate or control commit/tree identities')
    }
    if (manifest.candidate_parent_sha !== EXPECTED_PREVIOUS_CANDIDATE) {
      throw new Error('Control manifest candidate parent is not prior reviewed candidate')
    }
    requireDeep(changedFiles(EXPECTED_PREVIOUS_CANDIDATE, candidate), ["src/main/claude/structured/journal/claude-structured-journal-prompts.test.ts", "src/main/claude/structured/journal/claude-structured-prompt-ownership.ts", "src/main/claude/structured/turns/claude-structured-control-actions.ts", "src/main/codex/structured/prompts/codex-structured-prompt-ownership.ts", "src/main/codex/structured/turns/codex-structured-goal-stop.test.ts", "src/main/codex/structured/turns/codex-structured-goal-stop.ts", "src/main/codex/structured/turns/codex-structured-turn-open-wait.ts"], 'Seven-path repair delta')
    requireDeep(manifest.expected_candidate_paths, CANDIDATE_FILES, 'Candidate paths')
    requireDeep(manifest.expected_control_paths, CONTROL_FILES, 'Control paths')
    requireDeep(manifest.delta_from_six_file, DELTA_FROM_SIX_FILE, 'Thirteen-path delta')
    requireDeep(manifest.remote_actions, EXPECTED_REMOTE_ACTIONS, 'Remote action pins')
    requireDeep(manifest.graph, EXPECTED_GRAPH, 'Workflow graph')
    requireDeep(manifest.artifacts, EXPECTED_ARTIFACTS, 'Artifact limits')
    if (manifest.control_manifest?.path !== CONTROL_MANIFEST_PATH) {
      throw new Error('Control manifest self path mismatch')
    }
    if (
      manifest.workflow?.id !== 342513036 ||
      manifest.workflow?.path !== WORKFLOW_PATH ||
      manifest.workflow?.dispatch_ref !== 'orca-main/item181-claude-codex-control-v4' ||
      manifest.workflow?.sha256 !== workflowFileHash
    ) {
      throw new Error('Workflow declaration mismatch')
    }
    if (
      manifest.admission_helper?.path !== ADMISSION_PATH ||
      manifest.admission_helper?.sha256 !== admissionFileHash
    ) {
      throw new Error('Admission helper declaration mismatch')
    }

    if (!Array.isArray(manifest.blob_map) || manifest.blob_map.length !== CANDIDATE_FILES.length) throw new Error('Blob map length mismatch')
    requireDeep(manifest.blob_map.map((row) => row.path).sort(), CANDIDATE_FILES, 'Blob map paths')
    for (const row of manifest.blob_map) {
      const entry = git(['ls-tree', candidate, '--', row.path])
      if (row.git_blob === null) {
        if (entry !== '') throw new Error(`Expected deletion: ${row.path}`)
      } else {
        if (entry !== `${row.mode} blob ${row.git_blob}\t${row.path}`) throw new Error(`Blob or mode mismatch: ${row.path}`)
        if (sha256(raw(['show', `${candidate}:${row.path}`])) !== row.sha256) throw new Error(`Blob digest mismatch: ${row.path}`)
      }
    }

    appendFileSync(output, `source_sha=${candidate}\nsource_tree=${candidateTree}\ncontrol_sha=${control}\ncontrol_tree=${controlTree}\n`)
    console.log(JSON.stringify({
      admitted: true,
      repository: EXPECTED_REPOSITORY,
      base,
      sixFile,
      sixFileTree,
      candidate,
      candidateTree,
      control,
      controlTree,
      candidateFiles: CANDIDATE_FILES,
      deltaFromSixFile: DELTA_FROM_SIX_FILE,
      controlFiles: CONTROL_FILES,
      sixFilePatchSha256: sixFilePatch,
      candidatePatchSha256: candidatePatch,
      workflowFileSha256: workflowFileHash,
      admissionFileSha256: admissionFileHash,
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
