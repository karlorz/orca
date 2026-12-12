import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  NativeChatVisualsLaunch,
  PrepareNativeChatVisuals
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import {
  observeKeptVisualsPluginDir,
  type KeptVisualsPluginDir
} from '../process/acp-kept-visuals-plugin-dir'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import type { AcpKeptLaunch, AcpLaunchSpec } from './acp-launch-contract'
import type { AcpSkillRootsLaunch } from './acp-skill-roots'
import type { LinkedSkills, NativeChatSkillRoot } from '../../native-chat/native-chat-skill-roots'

export type AcpLaunchVisualsDeps = {
  prepareVisuals?: PrepareNativeChatVisuals
  logger?: StructuredAgentSessionLogger
}

/** What the child will see: inherited values under the launch's, less the removed keys. */
export function childEnvironmentView(
  env: Readonly<Record<string, string>>,
  inherited: NodeJS.ProcessEnv,
  envToDelete: readonly string[]
): Record<string, string> {
  const resolved = resolveProviderChildEnv({ env, envToDelete }, inherited)
  const view: Record<string, string> = {}
  for (const [key, value] of Object.entries(resolved)) {
    if (value !== undefined) {
      view[key] = value
    }
  }
  return view
}

/** Only a folder with skills: these agents read it once, so a later link reaches them as a list. */
export function acpVisualAndLinkedSkillRoots(
  visuals: NativeChatVisualsLaunch | null,
  linked: LinkedSkills
): { roots: NativeChatSkillRoot[]; linkedRoot: NativeChatSkillRoot | null } {
  const linkedRoot = linked.projects.length > 0 ? linked.root : null
  return {
    roots: [...(visuals ? [visuals.skill] : []), ...(linkedRoot ? [linkedRoot] : [])],
    linkedRoot
  }
}

function warnMissingVisuals(
  deps: AcpLaunchVisualsDeps,
  sessionId: string,
  version: string | null,
  message: string
): void {
  deps.logger?.warn(message, {
    scope: 'nativeChatVisuals.acp',
    sessionId,
    version
  })
}

function keptVisualsWarning(agent: string, presence: KeptVisualsPluginDir): string {
  if (presence === 'absent') {
    return `${agent} kept process has no visuals plugin-dir; it will attach on the next spawn`
  }
  if (presence === 'unreadable') {
    return `${agent} kept visuals plugin-dir could not be read`
  }
  return `${agent} kept visuals plugin-dir capability could not be confirmed`
}

/** Loading failures leave the chat without visuals and its linked skills in its instructions. */
export async function loadAcpSkillRoots(
  spec: Pick<AcpLaunchSpec, 'agent' | 'skillRoots'>,
  deps: AcpLaunchVisualsDeps,
  input: {
    sessionId: string
    roots: readonly NativeChatSkillRoot[]
    /** Orca's visuals skill, when it is one of the roots. */
    visualsRoot: NativeChatSkillRoot | null
    version: string | null
    env: Readonly<Record<string, string>>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
    kept?: AcpKeptLaunch
    keptPid?: number | null
    readKeptCommandLine?: (pid: number) => Promise<string | undefined>
  }
): Promise<AcpSkillRootsLaunch | null> {
  const { skillRoots } = spec
  if (!skillRoots || input.roots.length === 0) {
    return null
  }
  try {
    const launch = await skillRoots({
      roots: input.roots,
      version: input.version,
      env: childEnvironmentView(input.env, input.inherited, input.envToDelete)
    })
    if (input.visualsRoot && !launch?.loaded.includes(input.visualsRoot)) {
      const observeKeptArgv = spec.agent === 'grok' && input.kept !== undefined
      if (observeKeptArgv) {
        const presence = await observeKeptVisualsPluginDir({
          pluginDir: input.visualsRoot.pluginDir,
          pid: input.keptPid ?? null,
          ...(input.readKeptCommandLine ? { readCommandLine: input.readKeptCommandLine } : {})
        })
        if (presence === 'present') {
          return launch
        }
        warnMissingVisuals(
          deps,
          input.sessionId,
          input.version,
          keptVisualsWarning(spec.agent, presence)
        )
      } else {
        warnMissingVisuals(
          deps,
          input.sessionId,
          input.version,
          `${spec.agent} cannot load the visuals skill; the chat has no visuals`
        )
      }
    }
    return launch
  } catch (error) {
    deps.logger?.warn(`${spec.agent} skill folders could not be prepared`, {
      scope: 'nativeChatVisuals.acp',
      sessionId: input.sessionId,
      error
    })
    return null
  }
}

export type LoadLaunchAcpSkillRootsInput = {
  spec: Pick<AcpLaunchSpec, 'agent' | 'skillRoots'>
  deps: AcpLaunchVisualsDeps
  sessionId: string
  visuals: NativeChatVisualsLaunch | null
  linked: LinkedSkills
  version: string | null
  env: Readonly<Record<string, string>>
  envToDelete: readonly string[]
  inheritedEnv: NodeJS.ProcessEnv | undefined
  kept: AcpKeptLaunch | undefined
  readKeptCommandLine?: (pid: number) => Promise<string | undefined>
  lookupKeptPid?: (sessionId: string) => number | null
}

/** Skill folders for a launch after user overrides have chosen kept vs fresh. */
export async function loadLaunchAcpSkillRoots(input: LoadLaunchAcpSkillRootsInput): Promise<{
  skill: AcpSkillRootsLaunch | null
  loaded: readonly NativeChatSkillRoot[]
  skillLoaded: NativeChatVisualsLaunch | null
  inherited: NodeJS.ProcessEnv
  linkedRoot: NativeChatSkillRoot | null
}> {
  const inherited = input.inheritedEnv ?? process.env
  const { roots, linkedRoot } = acpVisualAndLinkedSkillRoots(input.visuals, input.linked)
  const lookupPid = input.lookupKeptPid ?? keptRunningProviderRelayPid
  const skill = await loadAcpSkillRoots(input.spec, input.deps, {
    sessionId: input.sessionId,
    roots,
    visualsRoot: input.visuals?.skill ?? null,
    version: input.version,
    env: input.env,
    envToDelete: input.envToDelete,
    inherited,
    kept: input.kept,
    keptPid: input.kept ? lookupPid(input.sessionId) : null,
    ...(input.readKeptCommandLine ? { readKeptCommandLine: input.readKeptCommandLine } : {})
  })
  const loaded = skill?.loaded ?? []
  const skillLoaded = input.visuals && loaded.includes(input.visuals.skill) ? input.visuals : null
  return { skill, loaded, skillLoaded, inherited, linkedRoot }
}
