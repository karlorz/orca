import { afterEach, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { commandDiscoveryRig } from './testing/acp-command-discovery.test-fixture'

const GROK = acpLaunchSpecFor('grok')!
const SKILL_PATH = '/home/u/.grok/installed-plugins/deep-research-1/skills/deep-research/SKILL.md'
const record = agentSessionRecordFixture({
  sessionId: 'chat-1',
  provider: 'grok',
  accountHome: { variable: 'GROK_HOME', path: '/accounts/grok' },
  location: { workspaceId: 'workspace-1', workspaceKind: 'folder' }
})

let dispose: (() => Promise<void>) | undefined
afterEach(async () => dispose?.())

it('lists a resting Grok chat from the folder catalog without starting a session', async () => {
  const rig = await commandDiscoveryRig(
    (child) =>
      child.agent.on('x.ai/commands/list', (frame) =>
        child.agent.reply(frame, {
          commands: [
            { name: 'compact', description: 'Compact the conversation' },
            {
              name: 'deep-research',
              description: 'Source-triaged research',
              _meta: { scope: 'user', path: SKILL_PATH, pluginName: 'deep-research' }
            }
          ]
        })
      ),
    {},
    GROK
  )
  dispose = rig.dispose

  const commands = await rig.catalog.settled(record, 5_000)

  expect(commands).toEqual([
    { name: 'compact', kind: 'command', description: 'Compact the conversation' },
    {
      name: 'deep-research',
      kind: 'skill',
      description: 'Source-triaged research',
      path: SKILL_PATH
    }
  ])
  expect(rig.children[0].agent.frames.map((frame) => frame.method)).not.toContain('session/new')
})

it('falls back to the underscore method on a Grok release that registers only that spelling', async () => {
  const rig = await commandDiscoveryRig(
    (child) => {
      child.agent.on('x.ai/commands/list', (frame) =>
        child.agent.fail(frame, -32601, 'Method not found')
      )
      child.agent.on('_x.ai/commands/list', (frame) =>
        child.agent.reply(frame, { commands: [{ name: 'goal', description: 'Set a goal' }] })
      )
    },
    {},
    GROK
  )
  dispose = rig.dispose

  const commands = await rig.catalog.settled(record, 5_000)

  expect(commands).toEqual([{ name: 'goal', kind: 'command', description: 'Set a goal' }])
})
