import { expect, it } from 'vitest'
import { persistableAutomationRunLaunchEnv } from './persistable-automation-run-launch-env'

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
