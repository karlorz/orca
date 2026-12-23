import { isAbsolute } from 'node:path'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { controllerUnitFromLive, observeLiveManager } from './daemon-adapter-qualification-live'
import {
  parseInheritedAdmissionJson,
  readInheritedAdmissionBytes,
  readProcessStdinCapped,
  type StdinChannel
} from './daemon-adapter-qualification-stdin'
import type { ManagerCall } from './daemon-adapter-qualification-system-bus'
import {
  isQualificationAdmissionError,
  QualificationAdmissionError,
  secretFreeErrorMessage
} from './daemon-adapter-qualification-errors'
import {
  refuseInheritedProductionIdentity,
  refuseNonLinuxPlatform
} from './daemon-adapter-qualification-isolation'
import {
  assertManifestSchedule,
  loadQualificationManifest,
  parseQualificationManifest
} from './daemon-adapter-qualification-manifest'
import {
  classifyLiveHandoverRefusal,
  classifyProtocolEligibility,
  protocolPairIsEligible,
  requiredPhasesFor
} from './daemon-adapter-qualification-outcomes'
import { buildQualificationReport, stringifyQualificationReport } from './daemon-adapter-qualification-report'
import { validateQualificationRoot } from './daemon-adapter-qualification-root'
import {
  QUALIFICATION_ENTRY_ID,
  type QualificationManifest,
  type QualificationPhase,
  type QualificationReport
} from './daemon-adapter-qualification-types'

const USAGE = `Usage: ${QUALIFICATION_ENTRY_ID} --manifest <absolute-path>`

export function parseQualificationArgv(argv: readonly string[]): { manifestPath: string } {
  if (argv.length === 0) {
    throw new QualificationAdmissionError('usage', USAGE)
  }
  let manifestPath: string | undefined
  const seen = new Set<string>()
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (seen.has(arg)) {
      throw new QualificationAdmissionError('duplicate_option', `duplicate_option:${arg}`)
    }
    if (arg === '--manifest') {
      seen.add(arg)
      manifestPath = argv[i + 1]
      i += 1
      continue
    }
    throw new QualificationAdmissionError('unknown_option', `unknown_option:${arg}`)
  }
  if (!manifestPath || !isAbsolute(manifestPath)) {
    throw new QualificationAdmissionError('usage', USAGE)
  }
  return { manifestPath }
}

function unsupportedRequiredPhases(
  manifest: QualificationManifest,
  extra: QualificationPhase[],
  nowMs: number
): QualificationPhase[] {
  const phases = [...extra]
  const present = new Set(phases.map((phase) => phase.name))
  for (const name of requiredPhasesFor(manifest.case)) {
    if (!present.has(name)) {
      phases.push({
        name,
        status: 'unobserved',
        reason: 'runtime_unavailable',
        atUnixMs: nowMs
      })
    }
  }
  return phases
}

export async function runDaemonAdapterQualification(
  argv: readonly string[],
  host: {
    platform: NodeJS.Platform
    env: NodeJS.ProcessEnv
    uid: number | undefined
    pid: number
    nowMs: number
    stdin?: StdinChannel
    managerCall?: ManagerCall
    readBootId?: () => Promise<string>
  } = {
    platform: process.platform,
    env: process.env,
    uid: process.getuid?.(),
    pid: process.pid,
    nowMs: Date.now(),
    stdin:
      process.stdin.isTTY === true
        ? { mode: 'tty' }
        : { mode: 'data', read: readProcessStdinCapped, deadlineMs: 5_000 }
  }
): Promise<{ report: QualificationReport; exitCode: number }> {
  refuseNonLinuxPlatform(host.platform)
  refuseInheritedProductionIdentity(host.env)
  const { manifestPath } = parseQualificationArgv(argv)
  const stdinChannel = host.stdin ?? { mode: 'none' as const }
  const stdinBytes = await readInheritedAdmissionBytes(stdinChannel)
  const manifest =
    stdinChannel.mode === 'data'
      ? parseQualificationManifest(parseInheritedAdmissionJson(stdinBytes!))
      : await loadQualificationManifest(manifestPath, host.uid)
  assertManifestSchedule(manifest, host.nowMs)
  const live =
    host.uid === undefined
      ? { status: 'unsupported' as const, reason: 'uid_unavailable' }
      : await observeLiveManager({
          uid: host.uid,
          pid: host.pid,
          call: host.managerCall,
          readBootId: host.readBootId
        })
  const admissionReason =
    live.status === 'observed'
      ? controllerUnitFromLive(live.unit, live.bootId).controlGroup !== manifest.isolation.cgroupPath
        ? 'control_group_mismatch'
        : 'cloud01_inert_proof_absent'
      : live.reason
  const admissionStatus =
    admissionReason === 'control_group_mismatch' ? 'refused' : 'unsupported'
  const eligible = protocolPairIsEligible(
    manifest.package.protocolVersions.legacy,
    manifest.package.protocolVersions.current
  )
  const phases: QualificationPhase[] = [
    {
      name: 'controller_admission',
      status: admissionStatus,
      reason: admissionReason,
      atUnixMs: host.nowMs
    },
    classifyProtocolEligibility({
      legacyProtocol: manifest.package.protocolVersions.legacy,
      currentProtocol: manifest.package.protocolVersions.current,
      rustPtyHandoverProtocol: RUST_PTY_HANDOVER_PROTOCOL_VERSION
    }),
    {
      name: 'cleanup',
      status: 'unsupported',
      reason: 'controller_cleanup_not_integrated',
      atUnixMs: host.nowMs
    }
  ]
  try {
    await validateQualificationRoot(manifest, host.uid)
    phases.push({
      name: 'endpoint_identity',
      status: 'unobserved',
      reason: 'runtime_unavailable',
      atUnixMs: host.nowMs
    })
  } catch (error) {
    phases.push({
      name: 'endpoint_identity',
      status: 'refused',
      reason: secretFreeErrorMessage(error),
      atUnixMs: host.nowMs
    })
  }
  if (manifest.case === 'declined-handover') {
    phases.push(
      classifyLiveHandoverRefusal({
        protocolEligible: eligible,
        declineReason: null
      })
    )
  } else {
    phases.push({
      name: 'live_handover_refusal',
      status: 'skipped',
      reason: 'discovery_case',
      atUnixMs: host.nowMs
    })
  }
  const report = buildQualificationReport({
    manifest,
    phases: unsupportedRequiredPhases(manifest, phases, host.nowMs),
    evidenceSource: live.status === 'observed' ? 'controller_manager' : 'absent',
    finalization: 'child_partial'
  })
  return { report, exitCode: 2 }
}

async function main(): Promise<void> {
  try {
    const { report, exitCode } = await runDaemonAdapterQualification(process.argv.slice(2))
    process.stdout.write(stringifyQualificationReport(report))
    process.exitCode = exitCode
  } catch (error) {
    const reason = secretFreeErrorMessage(error)
    process.stdout.write(
      `${JSON.stringify({
        schema: 'orca.daemon-adapter-qualification.report/v1',
        outcome: isQualificationAdmissionError(error) ? 'refused' : 'unsupported',
        runtimeAvailability: 'unsupported',
        evidenceSource: 'absent',
        entry: { id: QUALIFICATION_ENTRY_ID, cannotCertifyPublished: '1.4.308-14' },
        phases: [{ name: 'controller_admission', status: 'unsupported', reason }],
        blockers: [reason]
      })}\n`
    )
    process.stderr.write(`${USAGE}\n${reason}\n`)
    process.exitCode = 2
  }
}

const isDirectExecution = !process.env.VITEST && !process.env.ORCA_DAEMON_ENTRY_LOAD_CHECK
if (isDirectExecution) {
  void main()
}
