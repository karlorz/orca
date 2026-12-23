import { createHash } from 'node:crypto'
import { ControlBudget } from './daemon-adapter-qualification-control-budget'
import type { ControlHost } from './daemon-adapter-qualification-control-host'
import type { ControlEvidence } from './daemon-adapter-qualification-control-files'
import { controlJournalLine, controlReceiptBytes } from './daemon-adapter-qualification-control-report'
import { parseControlPlan } from './daemon-adapter-qualification-control-plan'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { fixtureManager, type ControlFixtureState, type ControlScenario } from './daemon-adapter-qualification-control-fixture-manager'

export function controlFixtures(scenario: ControlScenario = 'normal') {
  const runId = '0123456789abcdef0123456789abcdef'
  const files = [
    { name: 'daemon-adapter-qualification-controller-entry.js', sha256: 'b'.repeat(64) },
    { name: 'daemon-adapter-qualification-inert-entry.js', sha256: 'c'.repeat(64) },
    { name: 'node', sha256: 'd'.repeat(64) }
  ]
  const hash = createHash('sha256').update(files.map((file) => `${file.sha256}  ${file.name}\n`).join('')).digest('hex')
  const plan = parseControlPlan({
    schema: 'orca.daemon-adapter-qualification.control-plan/v1', mode: 'inert-normal-exit',
    runId, sourceCommit: '1'.repeat(40), createdAtUnixMs: 1000, expiresAtUnixMs: 91000,
    workload: { user: 'orca-q156-01234567', uid: 12000, gid: 12000 },
    artifacts: { directory: `/opt/orca-qualification-156/${hash}`, artifactSetSha256: hash, files },
    evidenceDirectory: `/var/lib/orca-qualification-156/evidence/${runId}`
  })
  const state: ControlFixtureState = {
    scenario, trace: [], started: false, terminal: false, replaced: false, cancelled: false,
    observed: false, now: 0, starts: 0, stops: 0
  }
  const budget = new ControlBudget(90_000, () => state.now)
  const checkpoints: Buffer[] = []
  const journal: Buffer[] = []
  let final: Buffer | null = null
  const evidence: ControlEvidence = {
    async append(step, detail) {
      journal.push(controlJournalLine(step, detail))
      state.trace.push(`journal:${step}`)
      if (step === 'observed_active') {
        state.observed = true
        if (scenario === 'replacement') {
          state.cancelled = true
        } else if (scenario === 'deadline') {
          state.now = 70_000
        } else {
          state.terminal = true
        }
      }
    },
    async checkpoint(receipt) {
      checkpoints.push(controlReceiptBytes(plan, receipt))
      state.trace.push('checkpoint')
    },
    async finalize(receipt) {
      if (scenario === 'finalize') {
        throw new QualificationAdmissionError('control_evidence', 'control_evidence')
      }
      final = controlReceiptBytes(plan, receipt)
      state.trace.push('finalized_receipt')
    }
  }
  const bootId = '11111111-2222-3333-4444-555555555555'
  const host: ControlHost = {
    nowUnixMs: () => 1000,
    async readBootId() {
      return scenario === 'boot' && state.observed ? 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' : bootId
    },
    async preflightFiles() {
      state.trace.push('preflight_files')
    },
    async reserveEvidence() {
      state.trace.push('reserve')
      return evidence
    },
    async assertUidIdle() {
      state.trace.push('uid_idle')
    },
    async captureKernel(_plan, pid, controlGroup) {
      state.trace.push('capture_kernel')
      return { pid, controlGroup, startTicks: '200', exe: `${plan.artifacts.directory}/node`,
        uid: plan.workload.uid, cgroupInode: '300' }
    },
    async confirmKernel() {
      state.trace.push('confirm_kernel')
      if (scenario === 'replacement') {
        state.replaced = true
      }
    },
    async observeCleanup() {
      state.trace.push('observe_cleanup')
      if (scenario === 'cleanup') {
        throw new QualificationAdmissionError('control_cgroup', 'control_cgroup')
      }
      return { empty: true, cgroupPresent: false, cgroupInode: '300' }
    }
  }
  return { plan, budget, host, state, checkpoints, journal, call: fixtureManager(plan, state),
    cancelled: () => state.cancelled,
    finalReceipt: () => final }
}
