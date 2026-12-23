import { describe, expect, it } from 'vitest'
import { runInertControl } from './daemon-adapter-qualification-control-run'
import { controlFixtures } from './daemon-adapter-qualification-control-fixture'

function execute(fixture: ReturnType<typeof controlFixtures>) {
  return runInertControl(fixture.plan, fixture.call, fixture.budget, fixture.cancelled, fixture.host)
}

function finalReceipt(fixture: ReturnType<typeof controlFixtures>) {
  const bytes = fixture.finalReceipt()
  expect(bytes).not.toBeNull()
  return JSON.parse(bytes!.toString('utf8'))
}

describe('inert controller manager-backed lifecycle', () => {
  it('finalizes verified normal cleanup before releasing metadata', async () => {
    const fixture = controlFixtures()
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'normal_exit_cleanup_observed', runtimeAvailability: 'unsupported',
      failure: null, cleanupFailure: null, cleanup: { empty: true, cgroupPresent: false, cgroupInode: '300' } })
    expect(finalReceipt(fixture)).toMatchObject({ outcome: 'normal_exit_cleanup_observed', runtimeAvailability: 'unsupported' })
    expect(fixture.state.starts).toBe(1)
    expect(fixture.state.stops).toBe(0)
    const trace = fixture.state.trace
    expect(trace.indexOf('journal:start_requested')).toBeLessThan(trace.indexOf('StartTransientUnit'))
    expect(trace.indexOf('observe_cleanup')).toBeLessThan(trace.indexOf('finalized_receipt'))
    expect(trace.indexOf('finalized_receipt')).toBeLessThan(trace.indexOf('UnrefUnit'))
    expect(fixture.checkpoints).toHaveLength(3)
  })

  it('reconciles one lost start reply and stops only the observed owned invocation', async () => {
    const fixture = controlFixtures('lost-start')
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'incomplete', failure: 'control_failed', cleanupFailure: null,
      startJob: null, stopJob: '/org/freedesktop/systemd1/job/11', cleanup: { empty: true } })
    expect(fixture.state.starts).toBe(1)
    expect(fixture.state.stops).toBe(1)
    expect(fixture.state.trace.filter((step) => step === 'capture_kernel')).toHaveLength(2)
    const trace = fixture.state.trace
    expect(trace.indexOf('confirm_kernel')).toBeLessThan(trace.indexOf('StopUnit'))
    expect(trace.indexOf('finalized_receipt')).toBeLessThan(trace.indexOf('UnrefUnit'))
    expect(finalReceipt(fixture).runtimeAvailability).toBe('unsupported')
  })

  it('refuses a stop when the invocation changes during the identity recheck', async () => {
    const fixture = controlFixtures('replacement')
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'incomplete', failure: 'control_cancelled',
      cleanupFailure: 'control_identity_changed', cleanup: null })
    expect(fixture.state.stops).toBe(0)
    expect(fixture.state.trace).not.toContain('observe_cleanup')
    expect(finalReceipt(fixture).outcome).toBe('incomplete')
  })

  it('leaves a policy mismatch incomplete and never stops an unproven invocation', async () => {
    const fixture = controlFixtures('policy')
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'incomplete', failure: 'control_policy',
      cleanupFailure: 'control_policy', identity: null, cleanup: null })
    expect(fixture.state.starts).toBe(1)
    expect(fixture.state.stops).toBe(0)
    expect(finalReceipt(fixture).outcome).toBe('incomplete')
  })

  it('rejects an existing unit before reservation or start', async () => {
    const fixture = controlFixtures('collision')
    await expect(execute(fixture)).rejects.toMatchObject({ code: 'control_unit_collision' })
    expect(fixture.state.starts).toBe(0)
    expect(fixture.state.stops).toBe(0)
    expect(fixture.state.trace).not.toContain('reserve')
    expect(fixture.finalReceipt()).toBeNull()
  })

  it('retains a final receipt when metadata release fails', async () => {
    const fixture = controlFixtures('unref')
    await expect(execute(fixture)).rejects.toMatchObject({ errorName: 'org.freedesktop.DBus.Error.Disconnected' })
    expect(finalReceipt(fixture)).toMatchObject({ outcome: 'normal_exit_cleanup_observed', runtimeAvailability: 'unsupported' })
    expect(fixture.state.trace.indexOf('finalized_receipt')).toBeLessThan(fixture.state.trace.indexOf('UnrefUnit'))
  })

  it('requires independent cleanup evidence even after terminal manager state', async () => {
    const fixture = controlFixtures('cleanup')
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'incomplete', failure: null, cleanupFailure: 'control_cgroup', cleanup: null })
    expect(finalReceipt(fixture).cleanup).toBeNull()
  })

  it('retains the reference and checkpoints when final persistence fails', async () => {
    const fixture = controlFixtures('finalize')
    await expect(execute(fixture)).rejects.toMatchObject({ code: 'control_evidence' })
    expect(fixture.finalReceipt()).toBeNull()
    expect(fixture.checkpoints).toHaveLength(3)
    expect(fixture.state.trace).not.toContain('UnrefUnit')
  })

  it('refuses cleanup after a boot identity change', async () => {
    const fixture = controlFixtures('boot')
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'incomplete', failure: 'control_boot_changed',
      cleanupFailure: 'control_boot_changed', cleanup: null })
    expect(fixture.state.stops).toBe(0)
    expect(fixture.state.trace).not.toContain('observe_cleanup')
  })

  it('uses the reserved cleanup allowance after the observation deadline', async () => {
    const fixture = controlFixtures('deadline')
    const receipt = await execute(fixture)
    expect(receipt).toMatchObject({ outcome: 'incomplete', failure: 'control_deadline',
      cleanupFailure: null, stopJob: '/org/freedesktop/systemd1/job/11', cleanup: { empty: true } })
    expect(fixture.state.starts).toBe(1)
    expect(fixture.state.stops).toBe(1)
    expect(fixture.budget.check()).toBe(20_000)
    expect(finalReceipt(fixture).outcome).toBe('incomplete')
  })
})
