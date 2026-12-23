import { describe, expect, it } from 'vitest'
import { parseControlPlan, assertControlPlanSchedule } from './daemon-adapter-qualification-control-plan'
import { buildControlBootstrap, parseControlBootstrap } from './daemon-adapter-qualification-control-bootstrap'

function input() {
  return {
    schema: 'orca.daemon-adapter-qualification.control-plan/v1', mode: 'inert-normal-exit',
    runId: '0123456789abcdef0123456789abcdef', sourceCommit: '1'.repeat(40),
    createdAtUnixMs: 1_000, expiresAtUnixMs: 91_000,
    workload: { user: 'orca-q156-01234567', uid: 12000, gid: 12000 },
    artifacts: { directory: `/opt/orca-qualification-156/${'a'.repeat(64)}`,
      artifactSetSha256: 'a'.repeat(64), files: [
        { name: 'daemon-adapter-qualification-controller-entry.js', sha256: 'b'.repeat(64) },
        { name: 'daemon-adapter-qualification-inert-entry.js', sha256: 'c'.repeat(64) },
        { name: 'node', sha256: 'd'.repeat(64) }
      ] },
    evidenceDirectory: '/var/lib/orca-qualification-156/evidence/0123456789abcdef0123456789abcdef'
  }
}

describe('inert control input boundary', () => {
  it('binds account, paths, exact keys, artifact names and fixed budget', () => {
    const value = input()
    expect(parseControlPlan(value).runId).toBe(value.runId)
    expect(() => parseControlPlan({ ...value, endpoint: '/production' })).toThrow()
    expect(() => parseControlPlan({ ...value, mode: 'adapter' })).toThrow()
    expect(() => parseControlPlan({ ...value, evidenceDirectory: '/tmp/escape' })).toThrow()
    expect(() => parseControlPlan({ ...value, expiresAtUnixMs: 91_001 })).toThrow()
    expect(() => parseControlPlan({ ...value, workload: { ...value.workload, uid: 0 } })).toThrow()
    value.artifacts.files[0].name = 'chunks/../entry.js'
    expect(() => parseControlPlan(value)).toThrow()
  })

  it('keeps bootstrap separate and requires a complete fixed wait before expiry', () => {
    const plan = parseControlPlan(input())
    expect(() => assertControlPlanSchedule(plan, 11_001)).toThrow()
    const bootstrap = buildControlBootstrap(plan)
    expect(parseControlBootstrap(bootstrap, 1_000)).toEqual({ waitMs: 15_000 })
    expect(() => parseControlBootstrap(bootstrap, 76_001)).toThrow()
    expect(() => parseControlBootstrap(Buffer.from([0xff]), 1_000)).toThrow()
    expect(() => parseControlBootstrap(Buffer.alloc(65_537), 1_000)).toThrow()
    const forged = { ...JSON.parse(bootstrap.toString()), waitMs: 1, admitsRuntime: true }
    expect(() => parseControlBootstrap(Buffer.from(JSON.stringify(forged)), 1_000)).toThrow()
  })
})
