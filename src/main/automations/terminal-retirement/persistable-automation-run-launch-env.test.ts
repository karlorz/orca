import { expect, it } from 'vitest'
import { persistableAutomationRunLaunchConfig } from './persistable-automation-run-launch-env'

it('keeps only allowlisted non-credential env and safe model/effort args in strict wrapper', () => {
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: '--model claude-sonnet-4 --effort=high',
      agentEnv: { TERM: 'xterm', LANG: 'C.UTF-8', ANTHROPIC_BASE_URL: 'https://custom.example' }
    })
  ).toBeNull()
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: '--model claude-sonnet-4',
      agentEnv: { TERM: 'xterm', LANG: 'C.UTF-8' }
    })
  ).toEqual({ agentArgs: '--model claude-sonnet-4', agentEnv: { TERM: 'xterm', LANG: 'C.UTF-8' } })
  expect(persistableAutomationRunLaunchConfig({ agentArgs: '', agentEnv: {} })).toEqual({
    agentArgs: '',
    agentEnv: {}
  })
})

it('refuses credential env names even when value looks harmless', () => {
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_TOKEN', 'SECRET_THING', 'AUTH_PASSWORD']) {
    expect(
      persistableAutomationRunLaunchConfig({ agentArgs: '', agentEnv: { [key]: 'redacted' } })
    ).toBeNull()
  }
})

it('refuses non-allowlisted args, shell syntax, assignments, and executable overrides', () => {
  const refusedArgs = [
    '--api-key sk-test',
    '--token=abc',
    'FOO=bar',
    'echo hi',
    '--resume sess-1',
    '--model "sonnet; rm -rf /tmp/x"',
    '--model "$(whoami)"',
    '--model "a && b"',
    '--model "a;id"',
    '--model `id`',
    '--model "unclosed'
  ]
  for (const agentArgs of refusedArgs) {
    expect(
      persistableAutomationRunLaunchConfig({ agentArgs, agentEnv: { TERM: 'xterm' } })
    ).toBeNull()
  }
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: '',
      agentEnv: { TERM: 'xterm' },
      agentCommand: 'sh -c evil'
    })
  ).toEqual({ agentArgs: '', agentEnv: { TERM: 'xterm' } })
})

it('is the only persistable launch helper exported by the module', async () => {
  const mod = await import('./persistable-automation-run-launch-env')
  expect(Object.keys(mod).sort()).toEqual(['persistableAutomationRunLaunchConfig'])
})
