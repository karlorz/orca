import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import { controlProbeArgv, type ControlPlan } from './daemon-adapter-qualification-control-plan'
import { SYSTEMD_SERVICE_IFACE } from './daemon-adapter-qualification-system-bus'

type Property = [string, [string, unknown]]

function policy(plan: ControlPlan): Property[] {
  return [
    ['Type', ['s', 'exec']], ['Restart', ['s', 'no']],
    ['RuntimeMaxUSec', ['t', 30_000_000n]], ['RuntimeRandomizedExtraUSec', ['t', 0n]],
    ['TimeoutStartUSec', ['t', 5_000_000n]], ['TimeoutStopUSec', ['t', 5_000_000n]],
    ['KillMode', ['s', 'control-group']], ['SendSIGKILL', ['b', true]],
    ['CPUQuotaPerSecUSec', ['t', 1_000_000n]], ['MemoryMax', ['t', 1_073_741_824n]],
    ['MemorySwapMax', ['t', 0n]], ['TasksMax', ['t', 64n]],
    ['User', ['s', String(plan.workload.uid)]], ['Group', ['s', String(plan.workload.gid)]],
    ['CPUAccounting', ['b', true]], ['MemoryAccounting', ['b', true]], ['TasksAccounting', ['b', true]],
    ['DynamicUser', ['b', false]], ['SupplementaryGroups', ['as', []]],
    ['Delegate', ['b', false]], ['NoNewPrivileges', ['b', true]],
    ['PrivateNetwork', ['b', true]], ['PrivateTmp', ['b', true]],
    ['ProtectHome', ['s', 'yes']], ['ProtectSystem', ['s', 'strict']],
    ['ProtectControlGroups', ['b', true]], ['RestrictSUIDSGID', ['b', true]],
    ['WorkingDirectory', ['s', '/']], ['Environment', ['as', []]],
    ['EnvironmentFiles', ['a(sb)', []]], ['PassEnvironment', ['as', []]],
    ['UnsetEnvironment', ['as', [
      'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
      'ORCA_TERMINAL_HANDLE', 'ORCA_USER_DATA_PATH', 'ORCA_AGENT_SESSION_SPAWN_TOKEN',
      'ORCA_AGENT_SESSION_TOOL_TOKEN', 'ORCA_BOT_TOOLS_TOKEN', 'MCP_TOKEN',
      'ORCA_QUAL_ADMIT', 'ORCA_QUAL_VERIFIED'
    ]]],
    ['StandardInput', ['s', 'data']], ['StandardOutput', ['s', 'null']], ['StandardError', ['s', 'null']],
    ['ExecStop', ['a(sasb)', []]], ['ExecStopPost', ['a(sasb)', []]]
  ]
}

export function controlProperties(plan: ControlPlan, bootstrap: Buffer): Property[] {
  const argv = controlProbeArgv(plan)
  return [
    ['Description', ['s', `Orca inert control ${plan.runId}`]],
    ['Slice', ['s', 'system.slice']],
    ...policy(plan),
    ['ExecStart', ['a(sasb)', [[argv[0], argv, false]]]],
    ['StandardInputData', ['ay', bootstrap]]
  ]
}

export async function assertControlPolicy(
  plan: ControlPlan,
  get: (iface: string, property: string) => Promise<unknown>
): Promise<void> {
  for (const [name, [, expected]] of policy(plan)) {
    const actual = await get(SYSTEMD_SERVICE_IFACE, name)
    if (typeof expected === 'bigint' ? actual !== expected : JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new QualificationAdmissionError('control_policy', 'control_policy')
    }
  }
}
