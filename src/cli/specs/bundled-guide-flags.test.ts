import { describe, expect, it } from 'vitest'
import { BUNDLED_SKILL_GUIDES } from '../skills/bundled-skill-guides'
import { validateCommandAndFlags } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_BOOLEAN_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { COMMAND_SPECS } from './index'

type GuideInvocation = {
  guide: string
  command: string
  flag: string
  booleanFlag: boolean
  snippet: string
}

const CLI_INVOCATION = /(?:^|[\s`(])(?:orca|orca-dev|orca-ide|ORCA)\s+([^\n`]*)/g

// Longest path first so `orchestration worker-start` never resolves as `orchestration worker`.
const SPECS_BY_DEPTH: CommandSpec[] = [...COMMAND_SPECS].sort(
  (a, b) => b.path.length - a.path.length
)

function findSpecForInvocation(invocation: string): CommandSpec | undefined {
  return SPECS_BY_DEPTH.find((spec) => {
    const prefix = `${spec.path.join(' ')} `
    return invocation === spec.path.join(' ') || invocation.startsWith(prefix)
  })
}

function collectGuideInvocations(): GuideInvocation[] {
  const found: GuideInvocation[] = []
  for (const guide of BUNDLED_SKILL_GUIDES) {
    for (const match of [guide.markdown, ...guide.references.map((ref) => ref.markdown)]
      .join('\n')
      .matchAll(CLI_INVOCATION)) {
      const invocation = match[1].trim()
      const spec = findSpecForInvocation(invocation)
      if (!spec) {
        continue
      }
      // Quoted values contain nested commands whose flags do not belong to orca.
      const orcaArgs = invocation.replace(/'[^']*'|"[^"]*"/g, ' ')
      const flags = [...orcaArgs.matchAll(/(?:^|[\s[(])--([a-z][a-z0-9-]*)/g)].map(
        (flag) => flag[1]
      )
      for (const flag of flags) {
        found.push({
          guide: guide.name,
          command: spec.path.join(' '),
          flag,
          booleanFlag:
            !spec.valueFlags?.includes(flag) &&
            (CLI_BOOLEAN_FLAGS.has(flag) || spec.booleanFlags?.includes(flag) === true),
          snippet: invocation.slice(0, 120)
        })
      }
    }
  }
  return found
}

describe('bundled skill guides', () => {
  const invocations = collectGuideInvocations()

  it('keeps the desktop-versus-LXC mobile pairing distinction in orca-cli', () => {
    const guide = BUNDLED_SKILL_GUIDES.find((entry) => entry.name === 'orca-cli')
    expect(guide?.markdown).toContain('Share this host')
    expect(guide?.markdown).toContain('orca pairing offer --scope mobile')
    expect(guide?.markdown).toContain('orca pairing offer --scope runtime')
    expect(
      [guide?.markdown, ...(guide?.references.map((ref) => ref.markdown) ?? [])].join('\n')
    ).toContain('orca serve --mobile-pairing')
    expect(
      [guide?.markdown, ...(guide?.references.map((ref) => ref.markdown) ?? [])].join('\n')
    ).toContain('combined local-and-remote view')
  })

  // Why: the guides ship inside the binary, so an example the parser rejects is a shipped defect.
  it('only documents flags the CLI parser accepts', () => {
    expect(invocations.length).toBeGreaterThan(0)
    const rejected = invocations.filter((invocation) => {
      try {
        validateCommandAndFlags(COMMAND_SPECS, {
          commandPath: invocation.command.split(' '),
          flags: new Map([[invocation.flag, invocation.booleanFlag ? true : 'placeholder']])
        })
        return false
      } catch {
        return true
      }
    })
    expect(
      rejected.map((entry) => `${entry.guide}: ${entry.command} --${entry.flag} (${entry.snippet})`)
    ).toEqual([])
  })
})
