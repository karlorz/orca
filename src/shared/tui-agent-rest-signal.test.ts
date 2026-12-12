import { describe, expect, it } from 'vitest'
import type { TuiAgent } from './agent-launch/catalog/tui-agent'
import { isTuiAgent, TUI_AGENT_CONFIG } from './agent-launch/catalog/tui-agent-config'
import {
  getTuiAgentRestSignal,
  type TuiAgentRestSignal
} from './agent-status/title/tui-agent-rest-signal'

// Exhaustive Record forces each new agent’s evidence choice into review.
const EXPECTED_REST_SIGNALS: Record<TuiAgent, TuiAgentRestSignal> = {
  dsh: 'hook-done',
  codex: 'synthetic-title',
  cursor: 'synthetic-title',
  pi: 'title',
  omp: 'title',
  droid: 'synthetic-title',
  hermes: 'synthetic-title',
  devin: 'synthetic-title',
  zcode: 'synthetic-title',
  claude: 'title',
  'claude-agent-teams': 'title',
  openclaude: 'title',
  opencode: 'title',
  opencode2: 'title',
  'mimo-code': 'title',
  'minimax-code': 'title',
  antigravity: 'title',
  // Jcode has a classified identity title; hook-done is trusted only for DSH’s enabled profile.
  jcode: 'title',
  aider: 'title',
  openclaw: 'title',
  copilot: 'title',
  grok: 'title',
  muse: 'ready-body',
  qoder: 'ready-body',
  'qoder-cn': 'ready-body',
  codebuddy: 'none',
  autohand: 'none',
  ante: 'none',
  trae: 'none',
  'prime-agent': 'none',
  goose: 'none',
  amp: 'none',
  kilo: 'none',
  kiro: 'none',
  crush: 'none',
  aug: 'none',
  cline: 'none',
  codebuff: 'none',
  freebuff: 'none',
  'command-code': 'none',
  continue: 'none',
  kimi: 'none',
  'mistral-vibe': 'none',
  'qwen-code': 'none',
  rovo: 'none',
  herdr: 'none',
  gemini: 'title',
  reasonix: 'none'
}

describe('getTuiAgentRestSignal', () => {
  it('declares a rest signal for every launchable agent', () => {
    const derived = Object.fromEntries(
      Object.keys(TUI_AGENT_CONFIG)
        .filter(isTuiAgent)
        .map((agent) => [agent, getTuiAgentRestSignal(agent)])
    )
    expect(derived).toEqual(EXPECTED_REST_SIGNALS)
  })
})
