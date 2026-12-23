import { describe, expect, it } from 'vitest'
import { parseControlLimit } from './daemon-adapter-qualification-control-kernel'
import { parseControlIds } from './daemon-adapter-qualification-control-proc'
import { controlJournalLine, controlReceiptBytes, type ControlReceipt } from './daemon-adapter-qualification-control-report'
import type { ControlPlan } from './daemon-adapter-qualification-control-plan'

const plan = {
  runId: '0123456789abcdef0123456789abcdef', sourceCommit: 'a'.repeat(40),
  workload: { user: 'orca-q156-01234567', uid: 12000, gid: 12000 },
  artifacts: { directory: `/opt/orca-qualification-156/${'b'.repeat(64)}`, artifactSetSha256: 'b'.repeat(64),
    files: [{ name: 'daemon-adapter-qualification-inert-entry.js', sha256: 'c'.repeat(64) }] }
} as ControlPlan

const incomplete = (): ControlReceipt => ({
  schema: 'orca.daemon-adapter-qualification.inert-control/v1', runId: plan.runId,
  unitName: `orca-qual-156-${plan.runId}.service`, sourceCommit: plan.sourceCommit,
  bootId: '11111111-2222-3333-4444-555555555555', outcome: 'incomplete',
  runtimeAvailability: 'unsupported', dependencies: null, failure: null, cleanupFailure: null, identity: null,
  startJob: null, stopJob: null, terminal: null, cleanup: null, accounting: null
})

describe('inert kernel and receipt boundaries', () => {
  it('rejects unlimited, negative and unsafe kernel limits and requires zero swap', () => {
    expect(parseControlLimit('1073741824\n', 1_073_741_824n)).toBe(1_073_741_824n)
    expect(parseControlLimit('0', 0n, true)).toBe(0n)
    for (const raw of ['max', '-1', '0', '1073741825', '18446744073709551616']) {
      expect(() => parseControlLimit(raw, 1_073_741_824n)).toThrow()
    }
    expect(() => parseControlLimit('1', 0n, true)).toThrow()
  })

  it('requires all four kernel credential identifiers with exact numeric syntax', () => {
    expect(parseControlIds('Name:\tnode\nUid:\t12000\t12000\t12000\t12000\n', 'Uid')).toEqual([12000, 12000, 12000, 12000])
    expect(() => parseControlIds('Uid: 12000 12000\n', 'Uid')).toThrow()
    expect(() => parseControlIds('Uid: 12000 0 12000 invalid\n', 'Uid')).toThrow()
  })

  it('serializes fixed fields and refuses forged completion or injected journal paths', () => {
    const receipt = incomplete()
    receipt.failure = 'password=secret'
    const bytes = controlReceiptBytes(plan, { ...receipt, token: 'secret' } as ControlReceipt)
    expect(bytes.toString()).not.toContain('secret')
    expect(JSON.parse(bytes.toString())).toMatchObject({ failure: 'control_failed', runtimeAvailability: 'unsupported' })
    expect(() => controlReceiptBytes(plan, { ...incomplete(), outcome: 'normal_exit_cleanup_observed' })).toThrow()
    expect(() => controlJournalLine('start_requested', { job: '/production/secret' })).toThrow()
    expect(controlJournalLine('start_requested', { job: '/org/freedesktop/systemd1/job/3' }).toString()).toBe(
      '{"state":"start_requested","job":"/org/freedesktop/systemd1/job/3"}\n'
    )
  })
})
