import { describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runInertControl } from './daemon-adapter-qualification-control-run'
import { controlFixtures, type ControlScenario } from './daemon-adapter-qualification-control-fixture'

async function runScenario(scenario: ControlScenario = {}, cancel = false) {
  const fixture = await controlFixtures(scenario)
  try {
    const receipt = await runInertControl(fixture.plan, fixture.call, fixture.budget, () => cancel)
    return { fixture, receipt }
  } finally {
    await fixture.cleanup()
  }
}

describe('inert controller manager-backed lifecycle', () => {
  it('starts, observes normal exit, finalizes cleanup evidence then unreferences', async () => {
    const result = await runScenario()
    expect(result.receipt.outcome).toBe('normal_exit_cleanup_observed')
    expect(result.receipt.runtimeAvailability).toBe('unsupported')
    expect(result.receipt.failure).toBeNull()
    expect(result.receipt.cleanupFailure).toBeNull()
    const start = result.fixture.calls.indexOf('org.freedesktop.systemd1.Manager:StartTransientUnit')
    const stop = result.fixture.calls.indexOf('org.freedesktop.systemd1.Manager:StopUnit')
    const unref = result.fixture.calls.indexOf('org.freedesktop.systemd1.Manager:UnrefUnit')
    expect(start).toBeGreaterThanOrEqual(0)
    expect(stop).toBe(-1)
    expect(unref).toBeGreaterThan(start)
    const receipt = await readFile(join(result.fixture.plan.evidenceDirectory, 'receipt.json'), 'utf8')
    expect(receipt).toContain('normal_exit_cleanup_observed')
    expect(result.fixture.calls.slice(0, start).some((call) => call.endsWith(':StopUnit'))).toBe(false)
    await expect(readdir(result.fixture.plan.evidenceDirectory)).resolves.toContain('journal.jsonl')
  })

  it('reconciles a lost start once and retains incomplete cleanup evidence', async () => {
    const result = await runScenario({ lostStart: true, hang: true }, true)
    expect(result.receipt.outcome).toBe('incomplete')
    expect(result.receipt.cleanupFailure).toBe('control_manager_identity')
    expect(result.receipt.stopJob).toBe('/org/freedesktop/systemd1/job/11')
    expect(result.receipt.runtimeAvailability).toBe('unsupported')
    expect(result.fixture.calls.filter((call) => call.endsWith(':StartTransientUnit'))).toHaveLength(1)
    expect(result.fixture.calls.filter((call) => call.endsWith(':StopUnit'))).toHaveLength(1)
  })

  it('refuses a second stop after replacement and retains incomplete evidence', async () => {
    const result = await runScenario({ replace: true })
    expect(result.receipt.outcome).toBe('incomplete')
    expect(result.receipt.cleanupFailure).toBe('control_identity_changed')
    expect(result.fixture.calls.filter((call) => call.endsWith(':StopUnit'))).toHaveLength(1)
    expect(result.fixture.calls.some((call) => call.endsWith(':UnrefUnit'))).toBe(false)
  })

  it('records changed policy without issuing a stop or finalizing', async () => {
    const fixture = await controlFixtures({ policy: true })
    try {
      await expect(runInertControl(fixture.plan, fixture.call, fixture.budget)).rejects.toThrow()
      expect(fixture.calls.some((call) => call.endsWith(':StopUnit'))).toBe(false)
      await expect(readdir(fixture.plan.evidenceDirectory)).resolves.toContain('journal.jsonl')
      await expect(readdir(fixture.plan.evidenceDirectory)).resolves.not.toContain('receipt.json')
    } finally {
      await fixture.cleanup()
    }
  })

  it('retains incomplete evidence when a collision prevents any effect', async () => {
    const result = await runScenario({ collision: true })
    expect(result.receipt.outcome).toBe('incomplete')
    expect(result.receipt.failure).toBe('control_unit_collision')
    expect(result.receipt.identity).toBeNull()
    expect(result.fixture.calls.some((call) => call.endsWith(':StartTransientUnit'))).toBe(false)
    expect(result.fixture.calls.some((call) => call.endsWith(':StopUnit'))).toBe(false)
  })

  it('rejects an unreference failure without converting durable evidence into runtime admission', async () => {
    const fixture = await controlFixtures({ refFailure: true })
    try {
      await expect(runInertControl(fixture.plan, fixture.call, fixture.budget)).rejects.toThrow()
      await expect(readFile(join(fixture.plan.evidenceDirectory, 'receipt.json'), 'utf8')).resolves.toContain('unsupported')
    } finally {
      await fixture.cleanup()
    }
  })
})
