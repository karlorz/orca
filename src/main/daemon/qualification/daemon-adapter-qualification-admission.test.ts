import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  controllerAdmissionAdmitsRuntime,
  controllerRuntimeCapability,
  openControllerTransport,
  validateControllerAdmission,
  type ControllerAdmissionExpected,
  type ControllerAdmissionObservation
} from './daemon-adapter-qualification-controller'
import { parseQualificationArgv, runDaemonAdapterQualification } from './daemon-adapter-qualification-entry'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { observeLinuxProcessIdentity } from './daemon-adapter-qualification-identity'
import { inspectChildLocalCgroupSanity } from './daemon-adapter-qualification-isolation'
import {
  parseManifestBytes,
  parseQualificationManifest
} from './daemon-adapter-qualification-manifest'
import {
  accumulateOutputChunks,
  buildMarkerCommand,
  collectBoundedFramedResponse,
  matchCommandResponse,
  type PhaseClock
} from './daemon-adapter-qualification-marker'
import {
  classifyLiveHandoverRefusal,
  classifyProtocolEligibility,
  decideQualificationOutcome,
  DISCOVERY_REQUIRED_PHASES
} from './daemon-adapter-qualification-outcomes'
import { buildQualificationReport } from './daemon-adapter-qualification-report'
import { validateQualificationRoot } from './daemon-adapter-qualification-root'
import {
  runAdapterObservationScript,
  runLiveAdapterPhases,
  type QualificationAdapterSurface
} from './daemon-adapter-qualification-run'
import {
  MAX_QUALIFICATION_MANIFEST_BYTES,
  QUALIFICATION_ENTRY_ID,
  QUALIFICATION_MANIFEST_SCHEMA,
  QUALIFICATION_MEMORY_MAX_BYTES,
  QUALIFICATION_PHASE_BUDGET_MS,
  QUALIFICATION_SCRATCH_MAX_BYTES,
  QUALIFICATION_TOTAL_BUDGET_MS
} from './daemon-adapter-qualification-types'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-qual-'))
  tempDirs.push(dir)
  chmodSync(dir, 0o700)
  return dir
}

function validManifest(rootPath: string, qualCase: 'discovery' | 'declined-handover' = 'discovery'): Record<string, unknown> {
  return {
    schema: QUALIFICATION_MANIFEST_SCHEMA,
    runId: 'run1',
    createdAtUnixMs: 1_000,
    expiresAtUnixMs: 1_000 + QUALIFICATION_TOTAL_BUDGET_MS,
    phaseBudgetMs: QUALIFICATION_PHASE_BUDGET_MS,
    case: qualCase,
    source: { commit: '515eed1833b99f5f13bcf74b36e9015b1298bec4', entryId: QUALIFICATION_ENTRY_ID },
    package: {
      candidateSha256: 'a'.repeat(64),
      legacySha256: 'b'.repeat(64),
      protocolVersions: { legacy: 69, current: 75 }
    },
    root: { path: rootPath },
    paths: { runtimeDir: 'runtime', historyDir: 'history', logDir: 'logs' },
    endpoints: {
      legacy: {
        protocolVersion: 69,
        socketName: 'daemon-v69.sock',
        tokenName: 'daemon-v69.token',
        pidName: 'daemon-v69.pid'
      },
      current:
        qualCase === 'declined-handover'
          ? {
              protocolVersion: 75,
              socketName: 'daemon-v75.sock',
              tokenName: 'daemon-v75.token',
              pidName: 'daemon-v75.pid'
            }
          : null
    },
    session: {
      sessionId: 'sess-1',
      incarnationId: 'inc-1',
      pid: 42,
      startTicks: '12345',
      ptyPath: '/dev/pts/3'
    },
    isolation: {
      runIdentity: 'orca-qual-run1',
      cgroupPath: '/orca-qual-run1.slice',
      cpuMax: 1,
      memoryMaxBytes: QUALIFICATION_MEMORY_MAX_BYTES,
      pidsMax: 32,
      scratchMaxBytes: QUALIFICATION_SCRATCH_MAX_BYTES
    }
  }
}

function fakeAdapter(
  outputOnWrite: string[] = []
): QualificationAdapterSurface & { writes: string[]; unsubscribed: boolean } {
  const writes: string[] = []
  const listeners: ((payload: { id: string; data: string }) => void)[] = []
  const surface: QualificationAdapterSurface & { writes: string[]; unsubscribed: boolean } = {
    protocolVersion: 69,
    writes,
    unsubscribed: false,
    async listProcesses() {
      return [{ id: 'sess-1', incarnationId: 'inc-1', rootProcessId: 42 }]
    },
    async spawn(opts) {
      return { id: opts.sessionId, incarnationId: opts.expectedIncarnationId, isReattach: true, pid: 42 }
    },
    write(id, data) {
      writes.push(data)
      for (const chunk of outputOnWrite) {
        for (const listener of listeners) {
          listener({ id, data: chunk })
        }
      }
    },
    onData(cb) {
      listeners.push(cb)
      return () => {
        surface.unsubscribed = true
        const index = listeners.indexOf(cb)
        if (index !== -1) {
          listeners.splice(index, 1)
        }
      }
    },
    async disconnectOnly() {}
  }
  return surface
}

const expectedIdentity = {
  pid: 42,
  startTicks: '12345',
  ptyPath: '/dev/pts/3',
  sessionId: 'sess-1',
  incarnationId: 'inc-1'
}

function validObservation(): ControllerAdmissionObservation {
  return {
    evidenceSource: 'test_seam',
    nowUnixMs: 2_000,
    activationUnixMs: 1_000,
    startupBudgetMs: 5_000,
    monotonicNowMs: 2_000,
    monotonicActivationMs: 1_000,
    unit: {
      type: 'exec',
      runtimeMaxSec: 600,
      runtimeRandomizedExtraSec: 0,
      restart: 'no',
      killMode: 'control-group',
      sendSigkill: true,
      timeoutStopSec: 10,
      execStop: null,
      execStopPost: null,
      cpuQuotaPercent: 100,
      memoryMaxBytes: QUALIFICATION_MEMORY_MAX_BYTES,
      memorySwapMaxBytes: 0,
      tasksMax: 32,
      controlGroup: '/orca-qual-run1.slice',
      invocationId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      bootId: '11111111-2222-3333-4444-555555555555'
    },
    artifacts: {
      candidateSha256: 'a'.repeat(64),
      legacySha256: 'b'.repeat(64),
      sourceCommit: '515eed1833b99f5f13bcf74b36e9015b1298bec4',
      entryId: QUALIFICATION_ENTRY_ID,
      protocolVersions: { legacy: 69, current: 75 }
    },
    processes: [
      {
        role: 'entry',
        pid: 8,
        startTicks: '1',
        argv0: 'node',
        controlGroup: '/orca-qual-run1.slice',
        invocationId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      },
      {
        role: 'legacy_daemon',
        pid: 9,
        startTicks: '2',
        argv0: 'daemon-entry',
        controlGroup: '/orca-qual-run1.slice',
        invocationId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      },
      {
        role: 'synthetic_shell',
        pid: 42,
        startTicks: '12345',
        argv0: 'bash',
        controlGroup: '/orca-qual-run1.slice',
        invocationId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        ptyPath: '/dev/pts/3'
      }
    ]
  }
}

function validExpected(): ControllerAdmissionExpected {
  return {
    artifacts: validObservation().artifacts,
    case: 'discovery',
    session: expectedIdentity,
    isolationCgroup: '/orca-qual-run1.slice',
    createdAtUnixMs: 500,
    expiresAtUnixMs: 1_000_000
  }
}

function statLine(pid: number, startTicks: string): string {
  return `${pid} (bash) ${['S', ...Array(18).fill('0'), startTicks].join(' ')}\n`
}

describe('daemon adapter qualification contract', () => {
  it('refuses a non-linux platform and inherited enable-style env before adapter load', async () => {
    await expect(
      runDaemonAdapterQualification(['--manifest', '/tmp/missing.json'], {
        platform: 'darwin',
        env: {},
        uid: 501,
        pid: 1,
        nowMs: 1
      })
    ).rejects.toMatchObject({ code: 'linux_only' })
    await expect(
      runDaemonAdapterQualification(['--manifest', '/tmp/missing.json'], {
        platform: 'linux',
        env: { ORCA_QUAL_ADMIT: '1' },
        uid: 1000,
        pid: 1,
        nowMs: 1
      })
    ).rejects.toMatchObject({ code: 'inherited_production_identity' })
  })

  it('rejects unknown report paths, duplicate options, extra fields, and oversized bytes', () => {
    expect(() => parseQualificationArgv(['--report', '/tmp/out.json'])).toThrowError(/unknown_option/)
    expect(() =>
      parseQualificationArgv(['--manifest', '/tmp/a.json', '--manifest', '/tmp/b.json'])
    ).toThrowError(/duplicate_option/)
    expect(() => parseQualificationManifest({ ...validManifest('/private/qual'), extra: true })).toThrowError(
      QualificationAdmissionError
    )
    expect(() => parseManifestBytes(Buffer.alloc(MAX_QUALIFICATION_MANIFEST_BYTES + 1))).toThrowError(
      /manifest_size/
    )
    const tooLong = validManifest('/private/qual')
    tooLong.expiresAtUnixMs = 1_000 + QUALIFICATION_TOTAL_BUDGET_MS + 1
    expect(() => parseQualificationManifest(tooLong)).toThrowError(/total_budget/)
  })

  it('refuses same-generation endpoints and discovery with a current endpoint', () => {
    const same = validManifest('/private/qual', 'declined-handover')
    ;(same.endpoints as { current: unknown }).current = {
      protocolVersion: 69,
      socketName: 'daemon-v69.sock',
      tokenName: 'daemon-v69.token',
      pidName: 'daemon-v69.pid'
    }
    ;(same.package as { protocolVersions: { current: number } }).protocolVersions.current = 69
    expect(() => parseQualificationManifest(same)).toThrowError(/endpoints_not_distinct/)
    const currentOnDiscovery = validManifest('/private/qual')
    ;(currentOnDiscovery.endpoints as { current: unknown }).current = {
      protocolVersion: 75,
      socketName: 'daemon-v75.sock',
      tokenName: 'daemon-v75.token',
      pidName: 'daemon-v75.pid'
    }
    expect(() => parseQualificationManifest(currentOnDiscovery)).toThrowError(
      /discovery_must_omit_current_endpoint/
    )
  })

  it('treats protocol 69 under 75 as eligibility passed and live handover refusal unsupported', () => {
    const eligibility = classifyProtocolEligibility({
      legacyProtocol: 69,
      currentProtocol: 75,
      rustPtyHandoverProtocol: 75
    })
    expect(eligibility.status).toBe('passed')
    expect(eligibility.reason).toContain('ineligible')
    const live = classifyLiveHandoverRefusal({ protocolEligible: false, declineReason: null })
    expect(live.status).toBe('unsupported')
    expect(live.reason).toBe('protocol_ineligible')
    const decided = decideQualificationOutcome('declined-handover', [
      eligibility,
      live,
      { name: 'controller_admission', status: 'unsupported' },
      { name: 'cleanup', status: 'unsupported' }
    ])
    expect(decided.outcome).not.toBe('completed')
    expect(decided.blockers.some((item) => item.startsWith('live_handover_refusal:unsupported'))).toBe(true)
  })

  it('does not pass live handover refusal on a non-Node decline', () => {
    const live = classifyLiveHandoverRefusal({
      protocolEligible: true,
      declineReason: 'another client is still connected to the running daemon'
    })
    expect(live.status).toBe('failed')
    expect(live.reason).toContain('unexpected_decline')
  })

  it('blocks completed when a required phase is missing, skipped, duplicated, or unobserved', () => {
    expect(decideQualificationOutcome('discovery', [{ name: 'discovery', status: 'passed' }]).outcome).not.toBe(
      'completed'
    )
    expect(
      decideQualificationOutcome('discovery', [{ name: 'controller_admission', status: 'skipped' }]).blockers.some(
        (item) => item.includes('controller_admission:skipped')
      )
    ).toBe(true)
    expect(
      decideQualificationOutcome('discovery', [
        { name: 'controller_admission', status: 'failed' },
        { name: 'controller_admission', status: 'passed' }
      ]).outcome
    ).toBe('failed')
    expect(
      decideQualificationOutcome(
        'discovery',
        DISCOVERY_REQUIRED_PHASES.map((name) => ({ name, status: 'passed' as const }))
      ).outcome
    ).toBe('completed')
  })

  it('never completes a test-seam report even if required phases passed', () => {
    const report = buildQualificationReport({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      phases: DISCOVERY_REQUIRED_PHASES.map((name) => ({ name, status: 'passed' as const })),
      evidenceSource: 'test_seam',
      finalization: 'child_partial'
    })
    expect(report.outcome).toBe('unsupported')
    expect(report.runtimeAvailability).toBe('unsupported')
    expect(controllerRuntimeCapability().admitsRuntime).toBe(false)
    expect(controllerAdmissionAdmitsRuntime({ ...validObservation(), evidenceSource: 'controller_manager' })).toBe(
      false
    )
  })

  it('does not write on identity mismatch or unobserved PTY and preserves the failure phase', async () => {
    const adapter = fakeAdapter(['ok'])
    const mismatch = await runAdapterObservationScript({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      expectedIdentity,
      openAdapter: async () => adapter,
      observeIdentity: async () => ({ pid: 42, startTicks: '999', ptyPath: '/dev/pts/3' }),
      correlationBefore: 'QualCorr01',
      correlationAfter: 'QualCorr02'
    })
    expect(adapter.writes).toEqual([])
    expect(mismatch.failed?.phase).toBe('pre_io_identity')
    expect(mismatch.phases.some((phase) => phase.name === 'pre_io_identity' && phase.status === 'refused')).toBe(
      true
    )
    const unobserved = fakeAdapter(['ok'])
    const result = await runAdapterObservationScript({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      expectedIdentity,
      openAdapter: async () => unobserved,
      observeIdentity: async () => null,
      correlationBefore: 'QualCorr01',
      correlationAfter: 'QualCorr02'
    })
    expect(unobserved.writes).toEqual([])
    expect(result.failed?.phase).toBe('pre_io_identity')
  })

  it('replaces an earlier phase pass when identity changes before write', async () => {
    let observations = 0
    const adapter = fakeAdapter()
    const result = await runAdapterObservationScript({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      expectedIdentity,
      openAdapter: async () => adapter,
      observeIdentity: async () => {
        observations += 1
        return {
          pid: 42,
          startTicks: observations < 3 ? '12345' : '99999',
          ptyPath: '/dev/pts/3'
        }
      },
      correlationBefore: 'QualCorr01',
      correlationAfter: 'QualCorr02'
    })
    expect(adapter.writes).toEqual([])
    expect(result.phases.filter((phase) => phase.name === 'pre_io_identity')).toEqual([
      { name: 'pre_io_identity', status: 'refused', reason: 'pre_write_identity_mismatch' }
    ])
  })

  it('labels post-disconnect identity failure separately from pre_io', async () => {
    let calls = 0
    const adapter = fakeAdapter(['QualCorr01\n'])
    const result = await runAdapterObservationScript({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      expectedIdentity,
      openAdapter: async () => adapter,
      observeIdentity: async () => {
        calls += 1
        if (calls <= 3) {
          return { pid: 42, startTicks: '12345', ptyPath: '/dev/pts/3' }
        }
        return { pid: 42, startTicks: '0', ptyPath: '/dev/pts/3' }
      },
      correlationBefore: 'QualCorr01',
      correlationAfter: 'QualCorr02',
      clock: {
        nowMs: () => 0,
        wait: async (_ms, signal) => {
          if (signal.aborted) {
            throw new Error('aborted')
          }
        }
      },
      phaseDeadlineMs: 5
    })
    expect(result.failed?.phase).toBe('post_disconnect_continuity')
    expect(result.phases.some((phase) => phase.name === 'pre_io_identity' && phase.status === 'passed')).toBe(true)
  })

  it('unsubscribes when write throws and preserves cleanup failures', async () => {
    const adapter = fakeAdapter()
    adapter.write = () => {
      throw new Error('write boom token=secret')
    }
    const result = await runAdapterObservationScript({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      expectedIdentity,
      openAdapter: async () => adapter,
      observeIdentity: async () => ({ pid: 42, startTicks: '12345', ptyPath: '/dev/pts/3' }),
      correlationBefore: 'QualCorr01',
      correlationAfter: 'QualCorr02',
      clock: {
        nowMs: () => 0,
        wait: async () => undefined
      },
      phaseDeadlineMs: 5
    })
    expect(adapter.unsubscribed).toBe(true)
    expect(result.failed).toBeDefined()
    expect(JSON.stringify(result)).not.toContain('secret')
    const leaking = fakeAdapter()
    leaking.disconnectOnly = async () => {
      throw new Error('disconnect boom')
    }
    const cleanup = await runAdapterObservationScript({
      manifest: parseQualificationManifest(validManifest('/private/qual')),
      expectedIdentity,
      openAdapter: async () => leaking,
      observeIdentity: async () => ({ pid: 42, startTicks: '12345', ptyPath: '/dev/pts/3' }),
      correlationBefore: 'QualCorr01',
      correlationAfter: 'QualCorr02',
      clock: {
        nowMs: () => 0,
        wait: async (_ms, signal) => {
          if (signal.aborted) {
            throw new Error('aborted')
          }
        }
      },
      phaseDeadlineMs: 5
    })
    expect(cleanup.cleanupErrors).toEqual(['disconnect_failed'])
    expect(cleanup.phases.some((phase) => phase.name === 'cleanup' && phase.status === 'failed')).toBe(true)
    expect(cleanup.failed?.phase).toBe('cleanup')
  })

  it('refuses an expired response deadline before subscribing or writing', async () => {
    let subscribed = false
    let wrote = false
    const result = await collectBoundedFramedResponse({
      subscribe: () => {
        subscribed = true
        return () => undefined
      },
      write: () => { wrote = true },
      command: 'unused',
      expectedLine: 'unused',
      deadlineMs: 5,
      clock: { nowMs: () => 6, wait: async () => undefined }
    })
    expect(result.match).toBe('timeout')
    expect(subscribed).toBe(false)
    expect(wrote).toBe(false)
  })

  it('collects deferred framed output, times out echo-only, and bounds overflow', async () => {
    const marker = buildMarkerCommand('QualCorr01')
    expect(
      matchCommandResponse({
        command: marker.command,
        expectedLine: marker.expectedLine,
        accumulated: `${marker.command}\n`
      })
    ).toBe('echo_only')
    let emit: ((chunk: string) => void) | undefined
    let unsubscribed = false
    const deferredClock: PhaseClock = {
      nowMs: () => 0,
      wait: (_ms, signal) =>
        new Promise((_resolve, reject) => {
          const onAbort = () => reject(new Error('aborted'))
          if (signal.aborted) {
            onAbort()
            return
          }
          signal.addEventListener('abort', onAbort, { once: true })
        })
    }
    const pending = collectBoundedFramedResponse({
      subscribe: (cb) => {
        emit = cb
        return () => {
          unsubscribed = true
        }
      },
      write: () => undefined,
      command: marker.command,
      expectedLine: marker.expectedLine,
      deadlineMs: 1_000,
      clock: deferredClock
    })
    await Promise.resolve()
    emit?.('Qual')
    await Promise.resolve()
    emit?.('Corr01\n')
    await expect(pending).resolves.toMatchObject({ match: 'passed' })
    expect(unsubscribed).toBe(true)

    let echoEmit: ((chunk: string) => void) | undefined
    let fireDeadline: () => void = () => undefined
    const timeoutClock: PhaseClock = {
      nowMs: () => 0,
      wait: (_ms, signal) =>
        new Promise((resolve, reject) => {
          fireDeadline = resolve
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
    }
    const echoPending = collectBoundedFramedResponse({
      subscribe: (cb) => {
        echoEmit = cb
        return () => undefined
      },
      write: () => undefined,
      command: marker.command,
      expectedLine: marker.expectedLine,
      deadlineMs: 20,
      clock: timeoutClock
    })
    await Promise.resolve()
    echoEmit?.(`${marker.command}\n`)
    fireDeadline()
    await expect(echoPending).resolves.toMatchObject({ match: 'timeout' })
    expect(accumulateOutputChunks(['x'.repeat(65_537)]).overflow).toBe(true)
  })

  it('keeps default controller transport unsupported and rejects NaN, duplicate roles, and future clocks', async () => {
    const transport = openControllerTransport()
    expect(transport.status).toBe('unsupported')
    if (transport.status === 'unsupported') {
      expect(transport.evidenceSource).toBe('absent')
    }
    await expect(runLiveAdapterPhases()).rejects.toMatchObject({ code: 'runtime_unavailable' })
    const observation = validObservation()
    expect(validateControllerAdmission(observation, validExpected())).toEqual({ ok: true })
    expect(controllerAdmissionAdmitsRuntime(observation)).toBe(false)
    expect(() =>
      validateControllerAdmission(
        { ...observation, unit: { ...observation.unit, cpuQuotaPercent: Number.NaN } },
        validExpected()
      )
    ).toThrowError(/cpu_quota/)
    expect(() =>
      validateControllerAdmission(
        {
          ...observation,
          processes: observation.processes.map((process, index) =>
            index === 0 ? { ...process, pid: Number.NaN } : process
          )
        },
        validExpected()
      )
    ).toThrowError(/process_pid/)
    expect(() =>
      validateControllerAdmission(
        {
          ...observation,
          processes: [...observation.processes, { ...observation.processes[0]!, role: 'entry', pid: 99 }]
        },
        validExpected()
      )
    ).toThrowError(/duplicate_process_role/)
    expect(() =>
      validateControllerAdmission(
        {
          ...observation,
          nowUnixMs: 500,
          activationUnixMs: 500,
          monotonicNowMs: 0,
          monotonicActivationMs: 1_000
        },
        validExpected()
      )
    ).toThrowError(/monotonic_before_activation/)
    expect(() =>
      validateControllerAdmission(
        { ...observation, unit: { ...observation.unit, timeoutStopSec: 120 } },
        validExpected()
      )
    ).toThrowError(/timeout_stop_oversized/)
    expect(() =>
      validateControllerAdmission(observation, { ...validExpected(), case: 'declined-handover' })
    ).toThrowError(/process_set_incomplete/)
    expect(() =>
      validateControllerAdmission(
        {
          ...observation,
          nowUnixMs: 1_000 + 20 * 60 * 1000 + 1,
          activationUnixMs: 1_000,
          monotonicNowMs: 1_000 + 20 * 60 * 1000 + 1,
          monotonicActivationMs: 1_000
        },
        validExpected()
      )
    ).toThrowError(/monotonic_elapsed/)
  })

  it('deduplicates shared /dev/pts links and refuses startticks replacement', async () => {
    const stat = statLine(42, '12345')
    const replaced = statLine(42, '99999')
    const observed = await observeLinuxProcessIdentity(42, '/proc', {
      readFile: async () => stat,
      readdir: async () => ['0', '1', '2'],
      readlink: async () => '/dev/pts/3'
    })
    expect(observed).toEqual({ pid: 42, startTicks: '12345', ptyPath: '/dev/pts/3' })
    let afterFd = false
    const swapped = await observeLinuxProcessIdentity(42, '/proc', {
      readFile: async () => {
        const current = afterFd ? replaced : stat
        afterFd = true
        return current
      },
      readdir: async () => ['0', '1', '2'],
      readlink: async () => '/dev/pts/3'
    })
    expect(swapped).toBeNull()
  })

  it('refuses a symlinked root and unlimited local cpu.max without treating that as supervisor trust', async () => {
    const dir = scratchDir()
    const root = join(dir, 'root')
    mkdirSync(root, { mode: 0o700 })
    chmodSync(root, 0o700)
    const link = join(dir, 'link')
    symlinkSync(root, link)
    const uid = process.getuid?.()
    if (uid === undefined) {
      return
    }
    const linked = parseQualificationManifest(validManifest(link))
    await expect(validateQualificationRoot(linked, uid)).rejects.toMatchObject({ code: 'root' })
    const procRoot = join(dir, 'proc')
    const cgroupFsRoot = join(dir, 'sys')
    mkdirSync(join(procRoot, '1'), { recursive: true })
    mkdirSync(join(cgroupFsRoot, 'orca-qual-run1.slice'), { recursive: true })
    writeFileSync(join(procRoot, '1', 'cgroup'), '0::/orca-qual-run1.slice\n')
    writeFileSync(join(cgroupFsRoot, 'orca-qual-run1.slice', 'cgroup.controllers'), 'cpu memory pids\n')
    writeFileSync(join(cgroupFsRoot, 'orca-qual-run1.slice', 'cpu.max'), 'max 100000\n')
    writeFileSync(join(cgroupFsRoot, 'orca-qual-run1.slice', 'memory.max'), `${QUALIFICATION_MEMORY_MAX_BYTES}\n`)
    writeFileSync(join(cgroupFsRoot, 'orca-qual-run1.slice', 'pids.max'), '32\n')
    const isolation = parseQualificationManifest(validManifest(dir)).isolation
    await expect(
      inspectChildLocalCgroupSanity(isolation, { selfPid: 1, paths: { procRoot, cgroupFsRoot } })
    ).rejects.toMatchObject({ code: 'cpu_unlimited' })
  })
})
