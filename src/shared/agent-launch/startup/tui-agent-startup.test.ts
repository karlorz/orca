import { describe, expect, it } from 'vitest'
import { buildAgentDraftLaunchPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { resolveAgentLaunchCommand, terminalSessionOptionInputs } from './tui-agent-launch-command'
import { getAgentResumeLaunchModelArgs } from './agent-resume-argv'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
import type { TuiAgent } from '../catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'
import { automationTerminalLaunchInputs } from '../../automations/launch/automation-launch-setup'
import type { Automation } from '../../automations/automation-definition'

function promptLaunch(
  agentArgs: string,
  shell: AgentStartupShell,
  agent: TuiAgent = 'claude',
  cmdOverride?: string
): string | undefined {
  return buildAgentStartupPlan({
    agent,
    prompt: 'Reply OK',
    cmdOverrides: cmdOverride ? { [agent]: cmdOverride } : {},
    platform: shell === 'posix' ? 'darwin' : 'win32',
    shell,
    agentArgs
  })?.launchCommand
}

describe('argv prompt separator (#48072)', () => {
  it('ends option parsing so a trailing variadic flag cannot take the prompt', () => {
    expect(promptLaunch('--permission-mode auto --disallowedTools Agent', 'posix')).toBe(
      "claude '--permission-mode' 'auto' '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
  })

  it('quotes the separator so a PowerShell function or .ps1 shim forwards it', () => {
    expect(promptLaunch('--disallowedTools Agent', 'powershell')).toBe(
      "claude '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
    expect(promptLaunch('--disallowedTools Agent', 'cmd')).toBe(
      'claude "--disallowedTools" "Agent" "--" "Reply OK"'
    )
  })
})

describe('home folder in typed arguments', () => {
  it.each([
    ['--add-dir ~/notes', 'posix', "claude '--add-dir' ~/'notes' '--' 'Reply OK'"],
    ["--add-dir ~/'My Notes'", 'posix', "claude '--add-dir' ~/'My Notes' '--' 'Reply OK'"],
    ["--name '~/Work Log'", 'posix', "claude '--name' '~/Work Log' '--' 'Reply OK'"],
    ['--add-dir ~/notes', 'powershell', "claude '--add-dir' '~/notes' '--' 'Reply OK'"]
  ] as const)('%s in %s', (agentArgs, shell, launchCommand) => {
    expect(promptLaunch(agentArgs, shell)).toBe(launchCommand)
  })
})

describe('PowerShell typographic single quotes (#57253)', () => {
  it('reads a doubled typographic quote inside a single-quoted literal as one', () => {
    const parsed = tokenizeStartupCommand(
      "'Bob\u2019\u2019s \u2018\u2018x\u201A\u201A\u201B\u201B'",
      'powershell'
    )
    expect(parsed.ok && parsed.tokens).toEqual(['Bob\u2019s \u2018x\u201A\u201B'])
  })
})

describe('backslashes in POSIX double quotes', () => {
  it.each([
    [String.raw`"In German.\nShort."`, String.raw`In German.\nShort.`],
    [String.raw`"\.env$"`, String.raw`\.env$`],
    [String.raw`"\$5 \"x\" \\"`, '$5 "x" \\']
  ])('%s', (typed, word) => {
    const parsed = tokenizeStartupCommand(typed, 'posix')
    expect(parsed).toMatchObject({
      ok: true,
      tokens: [word],
      spans: [{ divergesFromShell: false }]
    })
  })
})

describe('argv reserved prompts', () => {
  // mcode 0.8.3 runs `mcode -- logout` as its logout command but opens the TUI for `mcode -- 'logout '`.
  it.each([
    ['logout', "mcode '--' 'logout '"],
    ['update', "mcode '--' 'update '"],
    ['logout now', "mcode '--' 'logout now'"]
  ])('%s', (prompt, launchCommand) => {
    const plan = buildAgentStartupPlan({
      agent: 'minimax-code',
      prompt,
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix'
    })
    expect(plan?.launchCommand).toBe(launchCommand)
    expect(plan?.followupPrompt).toBeNull()
  })
})

describe('Windows PTY startup-command control-byte handling', () => {
  const allAgents = Object.keys(TUI_AGENT_CONFIG).filter((key): key is TuiAgent =>
    Object.hasOwn(TUI_AGENT_CONFIG, key)
  )

  it.each([
    'first line\nsecond line',
    'first line\r\nsecond line',
    'first line\rsecond line',
    'fix bug\x03continue',
    'fix bug\x1b[201~continue',
    'fix bug\x15continue',
    'fix bug\x08\x7fcontinue'
  ])('keeps raw C0/DEL bytes out of cmd and PowerShell launchCommand: %j', (prompt) => {
    for (const shell of ['cmd', 'powershell'] as const) {
      for (const agent of allAgents) {
        const plan = buildAgentStartupPlan({
          agent,
          prompt,
          cmdOverrides: {},
          platform: 'win32',
          shell
        })
        expect(plan, `expected startup plan for ${agent} (${shell})`).not.toBeNull()
        expect(
          hasControlByte(plan!.launchCommand),
          `${agent} (${shell}) launchCommand must not contain raw C0/DEL bytes`
        ).toBe(false)

        const draftPlan = buildAgentDraftLaunchPlan({
          agent,
          draft: prompt,
          cmdOverrides: {},
          platform: 'win32',
          shell
        })
        if (draftPlan) {
          expect(
            hasControlByte(draftPlan.launchCommand),
            `${agent} (${shell}) draft launchCommand must not contain raw C0/DEL bytes`
          ).toBe(false)
        }
      }
    }
  })

  it('keeps PowerShell TAB and multiline prompts inline via backtick escapes and round-trips cleanly', () => {
    const prompt = 'func main() {\n\tfmt.Println("$HOME")\n}'
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })
    expect(plan?.launchCommand).toBe('claude \'--\' "func main() {`n`tfmt.Println(""`$HOME"")`n}"')
    expect(plan?.followupPrompt).toBeNull()
    expect(hasControlByte(plan!.launchCommand)).toBe(false)
    const parsed = tokenizeStartupCommand(plan!.launchCommand, 'powershell')
    expect(parsed.ok && parsed.tokens).toEqual(['claude', '--', prompt])
    expect(parsed.ok && parsed.spans.every((span) => !span.divergesFromShell)).toBe(true)
  })
})

describe('quoted executable override head (#62791)', () => {
  const quoted = '"C:\\Program Files\\Vendor\\agent.exe" --model fast'
  const launch = (shell: AgentStartupShell, override: string, agent: TuiAgent = 'claude') =>
    buildAgentStartupPlan({
      agent,
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { [agent]: override },
      platform: shell === 'posix' ? 'darwin' : 'win32',
      shell
    })

  it('runs a quoted PowerShell head through the call operator and keeps the record shell-neutral', () => {
    for (const override of [quoted, "'C:\\Program Files\\Vendor\\agent.exe' --model fast"]) {
      const plan = launch('powershell', override)
      expect(plan?.launchCommand).toBe(`& ${override}`)
      expect(plan?.launchConfig.agentCommand).toBe(override)
    }
    const resume = (shell: AgentStartupShell) =>
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'abc' },
        cmdOverrides: {},
        platform: 'win32',
        shell,
        agentCommand: launch('powershell', quoted)!.launchConfig.agentCommand
      })!
    expect(resume('powershell').launchCommand).toMatch(/^& "C:\\Program Files/)
    expect(resume('powershell').launchConfig.agentCommand).toBe(quoted)
    expect(resume('cmd').launchCommand).toMatch(/^"C:\\Program Files/)
  })

  it('adds the call operator only for an explicit PowerShell shell', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { claude: quoted },
      platform: 'win32'
    })
    expect(plan?.launchCommand).toBe(quoted)
    const draft = (shell?: AgentStartupShell) =>
      buildAgentDraftLaunchPlan({
        agent: 'claude',
        draft: 'hi',
        cmdOverrides: { claude: quoted },
        platform: 'win32',
        shell
      })?.launchCommand
    expect(draft()).toMatch(/^"C:\\Program Files/)
    expect(draft('powershell')).toMatch(/^& "C:\\Program Files/)
  })

  it('leaves explicit call operators, bare heads, cmd and POSIX shells unchanged', () => {
    for (const [shell, override] of [
      ['powershell', `& ${quoted}`],
      ['powershell', 'C:\\Tools\\agent.exe --model fast'],
      ['cmd', quoted],
      ['posix', "'/opt/Vendor App/agent' --model fast"]
    ] as const) {
      expect(launch(shell, override)?.launchCommand).toBe(override)
    }
  })
})

function posixTokens(command: string): string[] {
  const parsed = tokenizeStartupCommand(command, 'posix')
  if (!parsed.ok) {
    throw new Error(`Expected valid POSIX command, got: ${parsed.error}`)
  }
  return parsed.tokens
}

/** Decodes the octal-escaped argv inside planHermesStartupQuery's real sh -c wrapper. */
function hermesQueryArgv(launchCommand: string): string[] {
  const outer = posixTokens(launchCommand)
  expect(outer.slice(0, 2)).toEqual(['sh', '-c'])
  const script = outer[2] ?? ''
  const match = /printf %b "([^"]+)"/.exec(script)
  expect(match).not.toBeNull()
  const bytes: number[] = []
  for (const entry of (match?.[1] ?? '').matchAll(/\\0([0-7]{3})/g)) {
    bytes.push(Number.parseInt(entry[1] ?? '', 8))
  }
  const invocation = new TextDecoder().decode(Uint8Array.from(bytes))
  return posixTokens(invocation)
}

function countToken(tokens: readonly string[], target: string): number {
  return tokens.filter((token) => token === target).length
}

describe('automation extraArgs and Grok agent profile launch invariants', () => {
  it('carries extraArgs once into Hermes nonempty query argv with query prompt normalization and suppression', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: '  Summarize updates  ',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--pass-session-id --tui',
      extraArgs: '--verbose --add-dir "docs folder"'
    })
    expect(plan).not.toBeNull()
    const launch = plan!
    expect(launch.followupPrompt).toBeNull()
    expect(launch.env?.ORCA_HERMES_STARTUP_QUERY).toBe('Summarize updates')

    const argv = hermesQueryArgv(launch.launchCommand)
    expect(argv.indexOf('chat')).toBeGreaterThanOrEqual(0)
    expect(countToken(argv, '--query=__ORCA_HERMES_STARTUP_QUERY__')).toBe(0)
    expect(argv.filter((token) => token.startsWith('--query=')).length).toBe(1)
    expect(countToken(argv, '--verbose')).toBe(1)
    expect(countToken(argv, '--add-dir')).toBe(1)
    expect(countToken(argv, 'docs folder')).toBe(1)
    expect(countToken(argv, '--pass-session-id')).toBe(1)
    expect(countToken(argv, '--tui')).toBe(1)
    expect(argv[argv.length - 1]).toBe('--tui')
    expect(argv.indexOf('chat')).toBeLessThan(argv.indexOf('--verbose'))
    expect(argv.indexOf('--verbose')).toBeLessThan(argv.indexOf('--tui'))
    expect(argv.indexOf('docs folder')).toBeLessThan(argv.length - 1)
  })

  it('keeps extraArgs once in the recorded Hermes command and once in recorded agentArgs when resumed args apply', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'Check inbox',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--pass-session-id',
      extraArgs: '--verbose'
    })!
    const recordedCommandTokens = posixTokens(plan.launchConfig.agentCommand ?? '')
    expect(countToken(recordedCommandTokens, '--verbose')).toBe(1)
    expect(countToken(recordedCommandTokens, '--pass-session-id')).toBe(1)
    expect(plan.launchConfig.agentCommand).not.toContain('Check inbox')
    expect(plan.launchConfig.agentArgs).toBeTypeOf('string')

    const queryArgv = hermesQueryArgv(plan.launchCommand)
    expect(countToken(queryArgv, '--verbose')).toBe(1)
    expect(countToken(queryArgv, '--pass-session-id')).toBe(1)
  })

  it('refuses malformed extraArgs and malformed agentArgs shell text before launch', () => {
    expect(
      buildAgentStartupPlan({
        agent: 'hermes',
        prompt: 'Run task',
        cmdOverrides: {},
        platform: 'darwin',
        shell: 'posix',
        extraArgs: '--add-dir "unclosed'
      })
    ).toBeNull()
    expect(
      buildAgentStartupPlan({
        agent: 'hermes',
        prompt: 'Run task',
        cmdOverrides: {},
        platform: 'darwin',
        shell: 'posix',
        extraArgs: '--verbose',
        agentArgs: '--bad "unclosed'
      })
    ).toBeNull()
    expect(
      buildAgentStartupPlan({
        agent: 'claude',
        prompt: 'Run task',
        cmdOverrides: {},
        platform: 'darwin',
        shell: 'posix',
        extraArgs: "--add-dir 'unclosed"
      })
    ).toBeNull()
  })

  it('inserts extraArgs before the -- terminator and keeps quoted multiword values as one token', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--add-dir "My Docs" --',
      extraArgs: '--verbose --name "Work Log"'
    })!
    const tokens = posixTokens(plan.launchCommand)
    const terminator = tokens.indexOf('--')
    expect(terminator).toBeGreaterThan(0)
    expect(countToken(tokens, '--verbose')).toBe(1)
    expect(countToken(tokens, 'Work Log')).toBe(1)
    expect(countToken(tokens, 'My Docs')).toBe(1)
    expect(tokens.indexOf('--verbose')).toBeLessThan(terminator)
    expect(tokens.indexOf('Work Log')).toBeLessThan(terminator)
    expect(tokens.indexOf('My Docs')).toBeLessThan(terminator)
    expect(tokens.lastIndexOf('Reply OK')).toBeGreaterThan(terminator)
  })

  it('reads sessionOptions.extraArgs once without duplicating it when extraArgs is omitted', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { extraArgs: '--verbose --add-dir "Team Notes"' }
    })!
    const tokens = posixTokens(plan.launchCommand)
    expect(countToken(tokens, '--verbose')).toBe(1)
    expect(countToken(tokens, '--add-dir')).toBe(1)
    expect(countToken(tokens, 'Team Notes')).toBe(1)
  })

  it('inserts Grok --agent minimal once with existing --agent and --agent= precedence before --', () => {
    const minimalPlan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' }
    })!
    const minimalTokens = posixTokens(minimalPlan.launchCommand)
    const minimalIdx = minimalTokens.findIndex(
      (token, index) => token === '--agent' && minimalTokens[index + 1] === 'minimal'
    )
    expect(minimalIdx).toBeGreaterThan(0)
    expect(minimalTokens.filter((token) => token === 'minimal').length).toBe(1)
    expect(minimalTokens.filter((token) => token === '--agent').length).toBe(1)

    const explicitPair = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '--agent custom-agent'
    })!
    const pairTokens = posixTokens(explicitPair.launchCommand)
    expect(countToken(pairTokens, 'minimal')).toBe(0)
    expect(pairTokens[pairTokens.indexOf('--agent') + 1]).toBe('custom-agent')

    const explicitEquals = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '--agent=custom-agent'
    })!
    const equalsTokens = posixTokens(explicitEquals.launchCommand)
    expect(countToken(equalsTokens, 'minimal')).toBe(0)
    expect(countToken(equalsTokens, '--agent=custom-agent')).toBe(1)

    const afterTerminator = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '-- --agent custom-agent'
    })!
    const termTokens = posixTokens(afterTerminator.launchCommand)
    const termIdx = termTokens.indexOf('--')
    const agentMinimalIdx = termTokens.findIndex(
      (token, index) => token === '--agent' && termTokens[index + 1] === 'minimal'
    )
    expect(agentMinimalIdx).toBeGreaterThan(0)
    expect(agentMinimalIdx).toBeLessThan(termIdx)
    expect(countToken(termTokens, 'minimal')).toBe(1)
  })

  it('preserves permission early-return and permission-composition shapes in resolveAgentSessionOptionLaunch', () => {
    const earlyReturn = resolveAgentSessionOptionLaunch('grok', { agentProfile: 'minimal' }, ['--foo'])
    expect(earlyReturn.permissionArgs).toBeUndefined()
    expect(earlyReturn.args.slice(0, 2)).toEqual(['--agent', 'minimal'])
    expect(earlyReturn.appliedValues).toEqual({})

    const explicitAgent = resolveAgentSessionOptionLaunch(
      'grok',
      { agentProfile: 'minimal' },
      ['--agent', 'other']
    )
    expect(explicitAgent.args).not.toContain('minimal')

    const claudePermission = resolveAgentSessionOptionLaunch(
      'claude',
      { permissionMode: 'full-access' },
      ['--foo']
    )
    expect(claudePermission.permissionArgs).toBeDefined()
    expect(claudePermission.permissionArgs!.length).toBeGreaterThan(0)
    expect(claudePermission.args.slice(-claudePermission.permissionArgs!.length)).toEqual([
      ...claudePermission.permissionArgs!
    ])
    expect(claudePermission.args).not.toContain('minimal')
  })

  it('keeps command override validation fail-closed when session options override agent args', () => {
    const badOverride = buildAgentStartupPlan({
      agent: 'claude',
      prompt: 'Reply OK',
      cmdOverrides: { claude: 'claude "unclosed' },
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { model: 'claude-sonnet-4-5' },
      sessionOptionsOverrideAgentArgs: true
    })
    expect(badOverride).toBeNull()
  })

  it('carries extraArgs in no-prompt launches and normal terminal launches without query wrapping', () => {
    const emptyHermes = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: '   ',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      allowEmptyPromptLaunch: true,
      extraArgs: '--verbose'
    })!
    expect(emptyHermes.launchCommand.startsWith('sh -c')).toBe(false)
    expect(emptyHermes.followupPrompt).toBeNull()
    expect(countToken(posixTokens(emptyHermes.launchCommand), '--verbose')).toBe(1)

    expect(
      buildAgentStartupPlan({
        agent: 'hermes',
        prompt: '',
        cmdOverrides: {},
        platform: 'darwin',
        shell: 'posix',
        extraArgs: '--verbose'
      })
    ).toBeNull()

    const normal = buildAgentStartupPlan({
      agent: 'claude',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--add-dir docs',
      extraArgs: '--verbose'
    })!
    expect(normal.launchCommand.startsWith('sh -c')).toBe(false)
    const normalTokens = posixTokens(normal.launchCommand)
    expect(countToken(normalTokens, '--verbose')).toBe(1)
    expect(countToken(normalTokens, '--add-dir')).toBe(1)
    expect(countToken(normalTokens, 'docs')).toBe(1)
    expect(countToken(posixTokens(normal.launchConfig.agentCommand ?? ''), '--verbose')).toBe(1)
  })

  it('keeps upstream extraAgentArgs separate from agentFlags in terminal launch inputs and Grok minimal argv', () => {
    const automation = {
      agentId: 'grok',
      agentFlags: '--verbose',
      agentProfile: 'minimal',
      extraAgentArgs: '--no-update'
    } as unknown as Automation
    const terminalInputs = automationTerminalLaunchInputs(automation)
    expect(terminalInputs.extraAgentArgs).toBe('--no-update')
    expect(terminalInputs.sessionOptions?.extraArgs).toBe('--verbose')
    expect(terminalInputs.sessionOptions?.agentProfile).toBe('minimal')

    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: terminalInputs.sessionOptions,
      agentArgs: terminalInputs.agentArgs ?? null
    })!
    const tokens = posixTokens(plan.launchCommand)
    expect(countToken(tokens, '--verbose')).toBe(1)
    expect(countToken(tokens, '--no-update')).toBe(0)
    expect(
      tokens.findIndex((token, index) => token === '--agent' && tokens[index + 1] === 'minimal')
    ).toBeGreaterThan(0)
  })
})

describe('Grok agent profile precedence when sessionOptionsOverrideAgentArgs is true', () => {
  it('respects explicit --agent value form before -- with sessionOptionsOverrideAgentArgs true', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '--agent custom-agent'
    })!
    const tokens = posixTokens(plan.launchCommand)
    const term = tokens.indexOf('--')
    expect(countToken(tokens, 'minimal')).toBe(0)
    const agentIdx = tokens.indexOf('--agent')
    expect(agentIdx).toBeGreaterThan(0)
    if (term !== -1) expect(agentIdx).toBeLessThan(term)
    expect(tokens[agentIdx + 1]).toBe('custom-agent')
  })

  it('respects explicit --agent=value form before -- with sessionOptionsOverrideAgentArgs true', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '--agent=custom-agent'
    })!
    const tokens = posixTokens(plan.launchCommand)
    const term = tokens.indexOf('--')
    expect(countToken(tokens, 'minimal')).toBe(0)
    const eqIdx = tokens.indexOf('--agent=custom-agent')
    expect(eqIdx).toBeGreaterThan(0)
    if (term !== -1) expect(eqIdx).toBeLessThan(term)
  })

  it('inserts minimal before -- but ignores --agent appearing after -- with sessionOptionsOverrideAgentArgs true', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '-- --agent custom-agent'
    })!
    const tokens = posixTokens(plan.launchCommand)
    const term = tokens.indexOf('--')
    expect(term).toBeGreaterThan(0)
    const minimalIdx = tokens.findIndex(
      (token, index) => token === '--agent' && tokens[index + 1] === 'minimal'
    )
    expect(minimalIdx).toBeGreaterThan(0)
    expect(minimalIdx).toBeLessThan(term)
    expect(countToken(tokens, 'minimal')).toBe(1)
    expect(tokens.indexOf('custom-agent')).toBeGreaterThan(term)
    expect(countToken(tokens, 'custom-agent')).toBe(1)
  })

  it('honors explicit --agent and --agent= precedence through the real terminalSessionOptionInputs route', () => {
    for (const rawArgs of ['--agent custom-agent', '--agent=custom-agent']) {
      const term = terminalSessionOptionInputs({
        agent: 'grok',
        settings: null,
        sessionOptions: { agentProfile: 'minimal' },
        agentArgs: rawArgs,
        shell: 'posix'
      })
      expect(term.sessionOptionsOverrideAgentArgs).toBe(true)
      const plan = buildAgentStartupPlan({
        agent: 'grok',
        prompt: 'Reply OK',
        cmdOverrides: {},
        platform: 'darwin',
        shell: 'posix',
        sessionOptions: term.sessionOptions,
        agentArgs: term.agentArgs,
        sessionOptionsOverrideAgentArgs: term.sessionOptionsOverrideAgentArgs
      })!
      const tokens = posixTokens(plan.launchCommand)
      expect(countToken(tokens, 'minimal')).toBe(0)
      expect(tokens.some((token) => token === 'custom-agent' || token === '--agent=custom-agent')).toBe(true)
    }

    const afterTerm = terminalSessionOptionInputs({
      agent: 'grok',
      settings: null,
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '-- --agent custom-agent',
      shell: 'posix'
    })
    const afterPlan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: afterTerm.sessionOptions,
      agentArgs: afterTerm.agentArgs,
      sessionOptionsOverrideAgentArgs: afterTerm.sessionOptionsOverrideAgentArgs
    })!
    const tokens = posixTokens(afterPlan.launchCommand)
    const term = tokens.indexOf('--')
    const minimalIdx = tokens.findIndex(
      (token, index) => token === '--agent' && tokens[index + 1] === 'minimal'
    )
    expect(minimalIdx).toBeGreaterThan(0)
    expect(minimalIdx).toBeLessThan(term)
    expect(tokens.indexOf('custom-agent')).toBeGreaterThan(term)
  })
})

describe('Grok minimal profile on cold resume and resume override route', () => {
  const resumeSession = (overrides: Record<string, unknown>) =>
    buildAgentResumeStartupPlan({
      agent: 'grok',
      providerSession: { key: 'session_id', id: 'sess-1' },
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      ...overrides
    })!

  it('getAgentResumeLaunchModelArgs retains only a pre-terminator minimal profile for Grok and never model/effort', () => {
    expect(getAgentResumeLaunchModelArgs('grok', ['--agent', 'minimal'])).toEqual(['--agent', 'minimal'])
    expect(getAgentResumeLaunchModelArgs('grok', ['--agent=minimal'])).toEqual(['--agent', 'minimal'])
    expect(getAgentResumeLaunchModelArgs('grok', ['--agent', 'other', '--agent', 'minimal'])).toEqual([])
    expect(getAgentResumeLaunchModelArgs('grok', ['--agent=other'])).toEqual([])
    expect(getAgentResumeLaunchModelArgs('grok', ['--', '--agent', 'minimal'])).toEqual([])
    expect(getAgentResumeLaunchModelArgs('grok', ['--model', 'grok-4', '--effort', 'high'])).toEqual([])
  })

  it('preserves Grok --agent minimal exactly once on cold resume when emitted by launch session options', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '--verbose'
    })!
    expect(plan).not.toBeNull()
    const resumed = resumeSession({
      agentCommand: plan.launchConfig.agentCommand,
      agentArgs: plan.launchConfig.agentArgs
    })
    const tokens = posixTokens(resumed.launchCommand)
    expect(countToken(tokens, 'minimal')).toBe(1)
    expect(countToken(tokens, '--agent')).toBe(1)
    const agentIdx = tokens.indexOf('--agent')
    expect(tokens[agentIdx + 1]).toBe('minimal')
    expect(countToken(tokens, '--verbose')).toBe(1)
    expect(countToken(tokens, '--resume')).toBe(1)
    expect(tokens[tokens.indexOf('--resume') + 1]).toBe('sess-1')
    const recorded = posixTokens(resumed.launchConfig.agentCommand ?? '')
    expect(countToken(recorded, 'minimal')).toBe(1)
    expect(countToken(recorded, '--agent')).toBe(1)
  })

  it('lets explicit --agent and --agent= before -- win over minimal on cold resume', () => {
    const pairPlan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '--agent custom-agent'
    })!
    const pairResume = resumeSession({
      agentCommand: pairPlan.launchConfig.agentCommand,
      agentArgs: pairPlan.launchConfig.agentArgs
    })
    const pairTokens = posixTokens(pairResume.launchCommand)
    expect(countToken(pairTokens, 'minimal')).toBe(0)
    expect(countToken(pairTokens, '--agent')).toBe(1)
    expect(pairTokens[pairTokens.indexOf('--agent') + 1]).toBe('custom-agent')

    const eqPlan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '--agent=custom-agent'
    })!
    const eqResume = resumeSession({
      agentCommand: eqPlan.launchConfig.agentCommand,
      agentArgs: eqPlan.launchConfig.agentArgs
    })
    const eqTokens = posixTokens(eqResume.launchCommand)
    expect(countToken(eqTokens, 'minimal')).toBe(0)
    expect(eqTokens.filter((t) => t.startsWith('--agent')).length).toBe(1)
    expect(eqTokens).toContain('--agent=custom-agent')
  })

  it('does not duplicate an explicit --agent minimal already in recorded agent args on cold resume', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--agent minimal'
    })!
    const resumed = resumeSession({
      agentCommand: plan.launchConfig.agentCommand,
      agentArgs: plan.launchConfig.agentArgs
    })
    const tokens = posixTokens(resumed.launchCommand)
    expect(countToken(tokens, 'minimal')).toBe(1)
    expect(countToken(tokens, '--agent')).toBe(1)
    expect(tokens.indexOf('--agent')).toBeLessThan(tokens.indexOf('--resume'))
  })

  it('never lets after -- text win or introduce a profile on cold resume', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      agentArgs: '-- --agent custom-agent'
    })!
    const resumed = resumeSession({
      agentCommand: plan.launchConfig.agentCommand,
      agentArgs: plan.launchConfig.agentArgs
    })
    const tokens = posixTokens(resumed.launchCommand)
    const term = tokens.indexOf('--')
    expect(term).toBeGreaterThan(0)
    const before = tokens.slice(0, term)
    const after = tokens.slice(term + 1)
    expect(countToken(before, '--agent')).toBe(1)
    expect(countToken(before, 'minimal')).toBe(1)
    expect(countToken(tokens, 'minimal')).toBe(1)
    expect(countToken(after, 'minimal')).toBe(0)
    expect(after[0]).toBe('--agent')
    expect(after[1]).toBe('custom-agent')

    const afterOnly = resumeSession({
      agentCommand: 'grok -- --agent minimal',
      agentArgs: '-- --agent minimal'
    })
    const onlyTokens = posixTokens(afterOnly.launchCommand)
    const onlyTerm = onlyTokens.indexOf('--')
    expect(countToken(onlyTokens.slice(0, onlyTerm), '--agent')).toBe(0)
    expect(countToken(onlyTokens.slice(0, onlyTerm), 'minimal')).toBe(0)
    expect(countToken(onlyTokens, 'minimal')).toBe(1)
  })

  it('does not invent minimal on cold resume when no minimal profile was recorded', () => {
    const plan = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--verbose'
    })!
    const resumed = resumeSession({
      agentCommand: plan.launchConfig.agentCommand,
      agentArgs: plan.launchConfig.agentArgs
    })
    const tokens = posixTokens(resumed.launchCommand)
    expect(countToken(tokens, 'minimal')).toBe(0)
    expect(countToken(tokens, '--agent')).toBe(0)
    expect(countToken(tokens, '--verbose')).toBe(1)
  })

  it('retains minimal once on the resume override route when session options carry it', () => {
    const base = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--verbose'
    })!
    const overridden = resumeSession({
      agentCommand: base.launchConfig.agentCommand,
      agentArgs: base.launchConfig.agentArgs,
      sessionOptions: { agentProfile: 'minimal' },
      sessionOptionsOverrideRecordedCommand: true
    })
    const tokens = posixTokens(overridden.launchCommand)
    expect(countToken(tokens, 'minimal')).toBe(1)
    expect(countToken(tokens, '--agent')).toBe(1)
    expect(countToken(tokens, '--verbose')).toBe(1)
    expect(tokens[tokens.indexOf('--agent') + 1]).toBe('minimal')
    const recorded = posixTokens(overridden.launchConfig.agentCommand ?? '')
    expect(countToken(recorded, 'minimal')).toBe(1)

    const explicitBase = buildAgentStartupPlan({
      agent: 'grok',
      prompt: 'Reply OK',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: '--agent custom-agent'
    })!
    const explicitOverride = resumeSession({
      agentCommand: explicitBase.launchConfig.agentCommand,
      agentArgs: explicitBase.launchConfig.agentArgs,
      sessionOptions: { agentProfile: 'minimal' },
      sessionOptionsOverrideRecordedCommand: true
    })
    const explicitTokens = posixTokens(explicitOverride.launchCommand)
    expect(countToken(explicitTokens, 'minimal')).toBe(0)
    expect(countToken(explicitTokens, '--agent')).toBe(1)
    expect(explicitTokens[explicitTokens.indexOf('--agent') + 1]).toBe('custom-agent')
  })

  it('keeps resolveAgentLaunchCommand resumeLaunch free of duplicate minimal and leaves other agent model args unchanged', () => {
    const resolved = resolveAgentLaunchCommand({
      agent: 'grok',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      sessionOptions: { agentProfile: 'minimal' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '-- --agent custom-agent'
    })
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      const rt = posixTokens(resolved.resumeLaunch.agentCommand)
      expect(countToken(rt, 'minimal')).toBe(1)
      expect(countToken(rt, '--agent')).toBe(2)
      const rTerm = rt.indexOf('--')
      expect(countToken(rt.slice(0, rTerm), '--agent')).toBe(1)
      expect(countToken(rt.slice(rTerm + 1), '--agent')).toBe(1)
    }
    expect(getAgentResumeLaunchModelArgs('claude', ['--model', 'm1', '--', '--model', 'm2'])).toEqual([
      '--model',
      'm1'
    ])
    expect(getAgentResumeLaunchModelArgs('antigravity', ['--model=m', '--effort', 'high'])).toEqual([
      '--model=m',
      '--effort',
      'high'
    ])
  })
})
