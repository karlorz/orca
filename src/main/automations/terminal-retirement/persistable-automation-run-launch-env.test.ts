import { expect, it } from 'vitest'
import {
  launchEnvRequiresProtectedRecovery,
  persistableAutomationRunLaunchConfig,
  persistableAutomationRunLaunchEnv
} from './persistable-automation-run-launch-env'

it('drops credential keys and keeps ordinary launch inputs', () => {
  expect(
    persistableAutomationRunLaunchEnv({
      CLAUDE_CODE_ENTRYPOINT: '/bin/claude',
      ANTHROPIC_API_KEY: 'sk-secret',
      OPENAI_API_KEY: 'sk-other',
      TERM: 'xterm-256color'
    })
  ).toEqual({
    CLAUDE_CODE_ENTRYPOINT: '/bin/claude',
    TERM: 'xterm-256color'
  })
})

it('refuses a recipe that still needs unprotected credentials', () => {
  expect(launchEnvRequiresProtectedRecovery({ ANTHROPIC_API_KEY: 'sk-secret' })).toBe(true)
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: '--resume sess-1',
      agentEnv: { ANTHROPIC_API_KEY: 'sk-secret', TERM: 'xterm' }
    })
  ).toBeNull()
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: 'ACME_CUSTOM_MARKER=synthetic-secret --resume sess-1',
      agentEnv: {}
    })
  ).toBeNull()
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: '--api-key synthetic-secret',
      agentEnv: {}
    })
  ).toBeNull()
  expect(
    persistableAutomationRunLaunchConfig({
      agentArgs: '--resume sess-1 --output-format=json',
      agentEnv: { TERM: 'xterm' }
    })
  ).toEqual({
    agentArgs: '--resume sess-1 --output-format=json',
    agentEnv: { TERM: 'xterm' }
  })
})
