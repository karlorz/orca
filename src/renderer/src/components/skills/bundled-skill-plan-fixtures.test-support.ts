import type {
  BundledSkillInstallResult,
  BundledSkillOp,
  BundledSkillPlan,
  BundledSkillPlanEntry
} from '../../../../shared/skills/bundled/bundled-skill-plan'

const HOME_DIRECTORY = '/home/u'

export function planOf(skills: readonly BundledSkillPlanEntry[]): BundledSkillPlan {
  return { scope: 'global', homeDirectory: HOME_DIRECTORY, skills, planDigest: 'b'.repeat(64) }
}

export function sharedEntry(
  name: string,
  kind: BundledSkillOp['kind'],
  extra: Pick<BundledSkillOp, 'reason' | 'replaceable'> = {}
): BundledSkillPlanEntry {
  return {
    name,
    digest: 'a'.repeat(64),
    ops: [
      {
        kind,
        path: `${HOME_DIRECTORY}/.agents/skills/${name}`,
        role: 'shared',
        agents: [],
        observed: { kind: 'absent' },
        cleanup: [],
        ...extra
      }
    ]
  }
}

export function doneResult(plan: BundledSkillPlan): BundledSkillInstallResult {
  return {
    scope: plan.scope,
    skills: plan.skills.map(({ name, ops }) => ({
      name,
      status: 'ran',
      ops: ops.map(({ path, kind, reason }) => ({
        path,
        kind,
        status: 'done',
        ...(reason ? { reason } : {})
      }))
    }))
  }
}
