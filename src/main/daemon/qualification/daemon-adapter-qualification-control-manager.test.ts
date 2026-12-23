import { describe, expect, it } from 'vitest'
import { encodeDbusMessage } from '../../linux-secret-service/dbus-wire'
import { decodeDbusMessage } from '../../linux-secret-service/dbus-wire-reader'
import { ControlManager, controlStartRequest } from './daemon-adapter-qualification-control-manager'
import { assertSameControlInvocation, controlFailureCode, controlTerminal } from './daemon-adapter-qualification-control-run'
import { ControlBudget } from './daemon-adapter-qualification-control-budget'
import { parseControlPlan } from './daemon-adapter-qualification-control-plan'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { controlFixtures } from './daemon-adapter-qualification-control-fixture'
import type { ControlUnitSnapshot } from './daemon-adapter-qualification-control-manager'

const plan = () => parseControlPlan({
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
})

const live: ControlUnitSnapshot = {
  unitPath: '/org/freedesktop/systemd1/unit/orca_2dqual',
  invocationId: '0123456789abcdef0123456789abcdef',
  controlGroup: '/system.slice/orca-qual-156-0123456789abcdef0123456789abcdef.service',
  pid: 123, activeState: 'active', subState: 'running', jobId: 0,
  result: 'success', execMainCode: 0, execMainStatus: 0
}

describe('inert controller safety invariants', () => {
  it('round-trips fixed transient argv and raw stdin bytes through the real codec', () => {
    const request = controlStartRequest(plan())
    const decoded = decodeDbusMessage(encodeDbusMessage({
      type: 1, flags: 2, serial: 1, destination: request.destination, path: request.path,
      interface: request.interface, member: request.member, signature: request.signature!, body: request.body!
    }))
    expect(decoded.signature).toBe('ssa(sv)a(sa(sv))')
    expect(decoded.body[0]).toBe('orca-qual-156-0123456789abcdef0123456789abcdef.service')
    expect(decoded.body[1]).toBe('fail')
    expect(decoded.body[3]).toEqual([])
    const properties = Object.fromEntries(decoded.body[2] as [string, unknown][])
    const directory = `/opt/orca-qualification-156/${'a'.repeat(64)}`
    expect(properties.ExecStart).toEqual([[`${directory}/node`, [
      `${directory}/node`, `${directory}/daemon-adapter-qualification-inert-entry.js`, '--inert-normal-exit'
    ], false]])
    expect(Buffer.isBuffer(properties.StandardInputData)).toBe(true)
    expect(JSON.parse((properties.StandardInputData as Buffer).toString('utf8'))).toMatchObject({
      schema: 'orca.daemon-adapter-qualification.inert-bootstrap/v1', mode: 'inert-normal-exit',
      waitMs: 15_000, probeSha256: 'c'.repeat(64)
    })
  })

  it('requires the same invocation before cleanup and terminal state without a job', () => {
    expect(() => assertSameControlInvocation(live, { ...live, invocationId: 'f'.repeat(32) })).toThrow()
    expect(() => assertSameControlInvocation(live, { ...live, pid: 456 })).toThrow()
    expect(() => assertSameControlInvocation(live, { ...live, controlGroup: '/other' })).toThrow()
    const terminal = { ...live, pid: 0, activeState: 'inactive', subState: 'dead', controlGroup: '' }
    expect(() => assertSameControlInvocation(live, terminal)).not.toThrow()
    expect(controlTerminal(terminal)).toBe(true)
    expect(controlTerminal({ ...terminal, jobId: 7 })).toBe(false)
    expect(controlTerminal({ ...terminal, pid: 123 })).toBe(false)
  })

  it('preserves cleanup allowance across repeated operations and wall-clock caps', () => {
    let now = 100
    const budget = new ControlBudget(90_000, () => now)
    expect(budget.check(20_000)).toBe(70_000)
    now += 69_999
    expect(budget.check(20_000)).toBe(1)
    now++
    expect(() => budget.check(20_000)).toThrow()
    budget.beginCleanup()
    expect(budget.check()).toBe(20_000)
    budget.limitToWallExpiry(10_000, 5_000)
    expect(budget.check()).toBe(5_000)
  })

  it('rejects malformed exit code and status before admitting a manager snapshot', async () => {
    for (const [property, value] of [
      ['ExecMainCode', '1'], ['ExecMainCode', 4], ['ExecMainStatus', undefined], ['ExecMainStatus', 256]
    ] as const) {
      const fixture = controlFixtures()
      fixture.state.started = true
      const manager = new ControlManager(fixture.plan, async (request) => {
        if (request.member === 'Get' && request.body?.[1] === property) {
          return [value]
        }
        return fixture.call(request)
      }, fixture.budget)
      await expect(manager.snapshot()).rejects.toMatchObject({ code: 'control_manager_identity' })
    }
  })

  it('sanitizes unknown and injected errors', () => {
    expect(controlFailureCode(new Error('password=secret'))).toBe('control_failed')
    expect(controlFailureCode(new QualificationAdmissionError('token=secret', 'secret'))).toBe('control_failed')
    expect(controlFailureCode(new QualificationAdmissionError('control_deadline', 'secret'))).toBe('control_deadline')
  })
})
