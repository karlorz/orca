import { describe, expect, it, vi } from 'vitest'
import { loadGrokSkillRoots } from './acp-skill-roots'
import { loadAcpSkillRoots, loadLaunchAcpSkillRoots } from './acp-structured-launch-skill-roots'
import type { AcpLaunchSpec } from './acp-launch-contract'
import {
  NO_LINKED_SKILLS,
  type NativeChatSkillRoot
} from '../../native-chat/native-chat-skill-roots'

const VISUALS = '/tmp/orca-test-native-chat-visuals'
const SESSION = 'session-test-1'
const PID = 4242
const visualsRoot: NativeChatSkillRoot = {
  pluginDir: VISUALS,
  skillsRoot: `${VISUALS}/skills`
}
const linkedRoot: NativeChatSkillRoot = {
  pluginDir: '/tmp/orca-test-linked-skills',
  skillsRoot: '/tmp/orca-test-linked-skills/skills',
  linksOut: true
}

const grokSpec: Pick<AcpLaunchSpec, 'agent' | 'args'> = {
  agent: 'grok',
  args: ({ fullAccess, pluginDirs }) => [
    'agent',
    ...(fullAccess ? ['--always-approve'] : []),
    ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    'stdio'
  ]
}

const otherSpec: Pick<AcpLaunchSpec, 'agent' | 'args'> = {
  agent: 'opencode',
  args: () => ['acp']
}

function input(overrides: {
  version: string | null
  kept?: 'running' | 'only'
  keptPid?: number | null
  commandLine?: string | undefined
}): Parameters<typeof loadAcpSkillRoots>[2] {
  return {
    sessionId: SESSION,
    roots: [visualsRoot],
    visualsRoot,
    version: overrides.version,
    env: {},
    envToDelete: [],
    inherited: {},
    ...(overrides.kept ? { kept: overrides.kept } : {}),
    ...(overrides.keptPid !== undefined ? { keptPid: overrides.keptPid } : {}),
    readKeptCommandLine: async () => overrides.commandLine
  }
}

describe('loadGrokSkillRoots', () => {
  it('loads visuals at 1.0.44 and skips linked roots; unknown or older versions load none', async () => {
    const supported = await loadGrokSkillRoots({
      roots: [visualsRoot, linkedRoot],
      version: '1.0.44',
      env: {}
    })
    expect(supported).toEqual({
      loaded: [visualsRoot],
      pluginDirs: [VISUALS]
    })
    expect(
      await loadGrokSkillRoots({ roots: [visualsRoot], version: '1.0.43', env: {} })
    ).toBeNull()
    expect(await loadGrokSkillRoots({ roots: [visualsRoot], version: null, env: {} })).toBeNull()
  })
})

describe('loadAcpSkillRoots visuals warnings', () => {
  it('does not warn when a fresh grok version can load the skill', async () => {
    const warn = vi.fn()
    const launch = await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({ version: '1.0.44' })
    )
    expect(launch?.loaded).toEqual([visualsRoot])
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns that a fresh grok below 1.0.44 has no visuals', async () => {
    const warn = vi.fn()
    const launch = await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({ version: '1.0.43' })
    )
    expect(launch).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      'grok cannot load the visuals skill; the chat has no visuals',
      expect.objectContaining({ version: '1.0.43' })
    )
  })

  it('warns that a fresh grok chat has no visuals when version is unknown', async () => {
    const warn = vi.fn()
    const launch = await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({ version: null })
    )
    expect(launch).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      'grok cannot load the visuals skill; the chat has no visuals',
      expect.objectContaining({
        scope: 'nativeChatVisuals.acp',
        sessionId: SESSION,
        version: null
      })
    )
  })

  it('does not warn when a kept grok argv already injects the visuals plugin-dir', async () => {
    const warn = vi.fn()
    const launch = await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({
        version: null,
        kept: 'running',
        keptPid: PID,
        commandLine: ['grok', 'agent', '--always-approve', '--plugin-dir', VISUALS, 'stdio'].join(
          '\0'
        )
      })
    )
    expect(warn).not.toHaveBeenCalled()
    expect(launch).toBeNull()
  })

  it('does not suppress the fresh warning when a spawn is not kept', async () => {
    const warn = vi.fn()
    const launch = await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({
        version: null,
        keptPid: PID,
        commandLine: ['grok', 'agent', '--plugin-dir', VISUALS, 'stdio'].join('\0')
      })
    )
    expect(launch).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      'grok cannot load the visuals skill; the chat has no visuals',
      expect.objectContaining({ sessionId: SESSION, version: null })
    )
  })

  it('does not observe argv for a non-grok kept agent', async () => {
    const warn = vi.fn()
    await loadAcpSkillRoots(
      { ...otherSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({
        version: null,
        kept: 'running',
        keptPid: PID,
        commandLine: ['opencode', '--plugin-dir', VISUALS].join('\0')
      })
    )
    expect(warn).toHaveBeenCalledWith(
      'opencode cannot load the visuals skill; the chat has no visuals',
      expect.objectContaining({ version: null })
    )
  })

  it('warns that a kept grok without plugin-dir waits for the next spawn', async () => {
    const warn = vi.fn()
    await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({
        version: null,
        kept: 'running',
        keptPid: PID,
        commandLine: ['grok', 'agent', '--always-approve', 'stdio'].join('\0')
      })
    )
    expect(warn).toHaveBeenCalledWith(
      'grok kept process has no visuals plugin-dir; it will attach on the next spawn',
      expect.objectContaining({ scope: 'nativeChatVisuals.acp', version: null })
    )
  })

  it('warns that capability could not be confirmed when a ps prefix match is ambiguous', async () => {
    const warn = vi.fn()
    await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({
        version: null,
        kept: 'running',
        keptPid: PID,
        commandLine: `grok --plugin-dir=${VISUALS} extra stdio`
      })
    )
    expect(warn).toHaveBeenCalledWith(
      'grok kept visuals plugin-dir capability could not be confirmed',
      expect.objectContaining({ version: null })
    )
  })

  it('warns that the plugin-dir could not be read when the pid or command line is missing', async () => {
    const warn = vi.fn()
    await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({ version: null, kept: 'running', keptPid: PID, commandLine: undefined })
    )
    await loadAcpSkillRoots(
      { ...grokSpec, skillRoots: loadGrokSkillRoots },
      { logger: { warn, error: vi.fn() } },
      input({ version: null, kept: 'only', keptPid: null })
    )
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[0]?.[0]).toBe('grok kept visuals plugin-dir could not be read')
    expect(warn.mock.calls[1]?.[0]).toBe('grok kept visuals plugin-dir could not be read')
  })
})

describe('loadLaunchAcpSkillRoots', () => {
  const visuals = { folder: '/tmp/orca-test-scratch', skill: visualsRoot }
  const spec = { ...grokSpec, skillRoots: loadGrokSkillRoots }

  it('skips pid lookup on a fresh launch and does not treat argv as loaded', async () => {
    const warn = vi.fn()
    const lookupKeptPid = vi.fn(() => PID)
    const result = await loadLaunchAcpSkillRoots({
      spec,
      deps: { logger: { warn, error: vi.fn() } },
      sessionId: SESSION,
      visuals,
      linked: NO_LINKED_SKILLS,
      version: null,
      env: {},
      envToDelete: [],
      inheritedEnv: {},
      kept: undefined,
      lookupKeptPid,
      readKeptCommandLine: async () => {
        throw new Error('must not read')
      }
    })
    expect(lookupKeptPid).not.toHaveBeenCalled()
    expect(result.skill).toBeNull()
    expect(result.loaded).toEqual([])
    expect(result.skillLoaded).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      'grok cannot load the visuals skill; the chat has no visuals',
      expect.objectContaining({ sessionId: SESSION })
    )
  })

  it('looks up the kept pid and does not fabricate loaded skill roots', async () => {
    const warn = vi.fn()
    const lookupKeptPid = vi.fn(() => PID)
    const result = await loadLaunchAcpSkillRoots({
      spec,
      deps: { logger: { warn, error: vi.fn() } },
      sessionId: SESSION,
      visuals,
      linked: NO_LINKED_SKILLS,
      version: null,
      env: {},
      envToDelete: [],
      inheritedEnv: {},
      kept: 'running',
      lookupKeptPid,
      readKeptCommandLine: async () =>
        ['grok', 'agent', '--plugin-dir', VISUALS, 'stdio'].join('\0')
    })
    expect(lookupKeptPid).toHaveBeenCalledWith(SESSION)
    expect(result.skill).toBeNull()
    expect(result.loaded).toEqual([])
    expect(result.skillLoaded).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })
})
