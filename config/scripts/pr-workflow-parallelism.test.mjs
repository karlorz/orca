import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import { classifyPrJobs } from './workflow/source-routing/pr-code-change-scope.mjs'

const workflow = parse(readFileSync('.github/workflows/pr.yml', 'utf8'))
const unitTestWorkflow = parse(readFileSync('.github/workflows/unit-tests.yml', 'utf8'))
const evidenceWorkflow = parse(
  readFileSync('.github/workflows/unit-selection-evidence.yml', 'utf8')
)

describe('PR workflow parallelism', () => {
  it('uses available hosted runners without weakening the required result', () => {
    for (const job of Object.values(workflow.jobs)) {
      if (job['runs-on']) {
        expect(job['runs-on']).toMatch(/^(ubuntu-slim|ubuntu-24.04(?:-arm)?|windows-2022)$/)
      }
    }
    expect(workflow.jobs.test.with.runner).toBe('ubuntu-24.04-arm')
    expect(workflow.jobs.verify['continue-on-error']).toBeUndefined()
    expect(workflow.jobs.verify.steps.every((step) => !step['continue-on-error'])).toBe(true)
  })

  it('requires the conditional real WSL result in the aggregate', () => {
    expect(workflow.jobs.verify.needs).toContain('windows_wsl')
    const gate = workflow.jobs.verify.steps.find(
      (step) => step.name === 'Require successful checks'
    )
    expect(gate.env.WINDOWS_WSL).toBe('${{ needs.windows_wsl.result }}')
    expect(gate.env.WINDOWS_WSL_SHOULD_RUN).toBe(
      "${{ needs.code_paths.outputs.wsl_source_changed || 'false' }}"
    )
    expect(gate.run).toContain('check_job windows_wsl "$WINDOWS_WSL" "$WINDOWS_WSL_SHOULD_RUN"')
  })

  it('enforces import boundaries in the required static-analysis checks', () => {
    const guard = workflow.jobs.preflight.steps.find((step) =>
      step.run?.includes(
        'bun config/scripts/static-analysis/process-boundaries/check-import-boundaries.mjs'
      )
    )
    expect(guard?.if).toBe('!cancelled()')
    expect(guard?.env.PREFLIGHT_PHASE_SELECTED).toBe(
      "${{ needs.code_paths.outputs.static_analysis == 'true' }}"
    )
    expect(guard?.background).toBe(true)
    const guardIndex = workflow.jobs.preflight.steps.indexOf(guard)
    const waitIndex = workflow.jobs.preflight.steps.findIndex((step) => step.wait === guard.id)
    expect(waitIndex).toBeGreaterThan(guardIndex)
    expect(guard?.['continue-on-error']).toBeUndefined()
  })

  it('keeps advisory unit-selection evidence off the gate', () => {
    // Keep advisory continue-on-error work off unit-tests.yml’s critical path: caller needs:test otherwise waits ~36s beyond last shard.
    const evidence = workflow.jobs.unit_selection_evidence
    expect(evidence.uses).toBe('./.github/workflows/unit-selection-evidence.yml')
    expect(evidence.needs).toEqual(['unit_plan', 'test'])
    for (const [result, cancelled, expected] of [
      ['success', false, true],
      ['failure', false, true],
      ['skipped', false, false],
      ['cancelled', false, false],
      ['success', true, false],
      ['failure', true, false]
    ]) {
      expect(
        runInNewContext(evidence.if.slice(3, -2), {
          cancelled: () => cancelled,
          needs: { test: { result } }
        })
      ).toBe(expected)
    }
    expect(workflow.jobs.verify.needs).not.toContain('unit_selection_evidence')
    expect(unitTestWorkflow.jobs.selection_evidence).toBeUndefined()
    const job = evidenceWorkflow.jobs.selection_evidence
    expect(job['continue-on-error']).toBe(true)
  })

  it('runs the advisory CLI without an action credential and preserves failures', async () => {
    const steps = evidenceWorkflow.jobs.selection_evidence.steps
    expect(steps.some((step) => step.uses?.startsWith('actions/setup-node@'))).toBe(false)
    const comparison = steps.find((step) => step.name === 'Compare selection with full results')
    expect(comparison.uses).toBe('actions/github-script@v8')
    expect(comparison.with['github-token']).toBe('unused')
    const env = { 'INPUT_GITHUB-TOKEN': 'test-token', GITHUB_STEP_SUMMARY: '/tmp/summary' }
    const failure = new Error('comparison failed')
    const result = runInNewContext(`(async () => { ${comparison.with.script} })()`, {
      process: { env, execPath: '/bundled/node24' },
      exec: {
        exec: async (command, args, options) => {
          expect(command).toBe('/bundled/node24')
          expect(args).toEqual([
            'config/scripts/ci/unit-selection/ci-unit-selection-review.mjs',
            'unit-evidence'
          ])
          expect(options.env).toEqual({ GITHUB_STEP_SUMMARY: '/tmp/summary' })
          throw failure
        }
      }
    })
    await expect(result).rejects.toBe(failure)
    expect(env['INPUT_GITHUB-TOKEN']).toBe('test-token')
  })
})

it('keeps the retired layout-owner experiment out of PR jobs', () => {
  for (const job of Object.values(workflow.jobs)) {
    expect(job.with?.layout_owner).toBeUndefined()
    expect(job.uses).not.toBe('./.github/workflows/layout-owner-e2e.yml')
  }
})

describe('explicit manual full validation', () => {
  it('accepts explicit manual runs without adding another push trigger', () => {
    expect(workflow.on.push).toBeUndefined()
    expect(workflow.on.workflow_dispatch.inputs.diff_base).toEqual({
      description:
        'Full lowercase commit SHA preceding this source; includes the complete feature range.',
      required: true,
      type: 'string'
    })
    expect(workflow.on.pull_request.types).toContain('ready_for_review')
    expect(workflow.concurrency.group).toBe(
      'pr-checks-${{ github.event.pull_request.number || github.ref }}'
    )
    expect(workflow.jobs.verify.if).toBe(
      "${{ !cancelled() && github.event.pull_request.draft != true && !(github.event_name == 'workflow_dispatch' && inputs.generation_only) }}"
    )
  })

  it('uses the existing fail-closed full routing for manual events', () => {
    const filter = workflow.jobs.code_paths.steps.find((step) => step.id === 'filter')
    expect(filter.run).toContain('if [ "$GITHUB_EVENT_NAME" != pull_request ]; then')
    expect(filter.run).toContain('pr-code-change-scope.mjs </dev/null')
    expect(Object.values(classifyPrJobs([])).every((selected) => selected === true)).toBe(true)
    const smoke = workflow.jobs.orcad_terminal_smoke.steps.find(
      (step) => step.id === 'orcad-smoke-scope'
    )
    expect(smoke.run).toContain("echo 'run=true'")
    expect(smoke.run.indexOf('exit 0')).toBeLessThan(smoke.run.indexOf('DIFF_BASE='))
    const e2e = workflow.jobs.code_paths.steps.find((step) => step.id === 'e2e_filter')
    expect(e2e.run).toContain('WSL_SOURCE_CHANGED=true')
  })

  it('retains explicit ancestor history for changed-line and repository guards', () => {
    for (const name of [
      'code_paths',
      'preflight',
      'preflight_ratchets',
      'preflight_quality',
      'preflight_generated',
      'orcad_terminal_smoke'
    ]) {
      const checkout = workflow.jobs[name].steps.find((step) =>
        step.uses?.startsWith('actions/checkout@')
      )
      expect(checkout.with['fetch-depth']).toBe(
        "${{ github.event_name == 'pull_request' && 50 || 0 }}"
      )
    }
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps ?? []) {
        if (step.env?.BASE_SHA) {
          expect(step.env.BASE_SHA).toBe(
            '${{ inputs.diff_base || github.event.pull_request.base.sha || github.event.before }}'
          )
        }
      }
    }
    for (const name of ['e2e', 'windows_wsl']) {
      expect(workflow.jobs[name].with.ref).toBe(
        '${{ github.event.pull_request.head.sha || github.sha }}'
      )
    }
  })
})

it('keeps the required dispatch base out of shell interpolation and exposes its resolved identity', () => {
  expect(workflow.env.ORCA_CI_DISPATCH_BASE).toBe(
    "${{ github.event_name == 'workflow_dispatch' && inputs.diff_base || '' }}"
  )
  const guard = workflow.jobs.code_paths.steps.find((step) => step.id === 'diff_base')
  expect(guard.run).toContain('git-pull-request-diff-base.mjs "$BASE_SHA"')
  expect(guard.run).toContain('sha=$DIFF_BASE')
  expect(workflow.jobs.code_paths.outputs.diff_base).toBe('${{ steps.diff_base.outputs.sha }}')
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      expect(step.run ?? '').not.toContain('inputs.diff_base')
    }
  }
})

it('isolates generation dispatch while preserving ordinary required aggregate eligibility', () => {
  const generate = workflow.jobs.generate_guides
  expect(generate.if).toBe("github.event_name == 'workflow_dispatch' && inputs.generation_only")
  expect(generate.needs).toBeUndefined()
  expect(workflow.jobs.verify.needs).not.toContain('generate_guides')
  expect(workflow.on.workflow_dispatch.inputs.generation_only.default).toBe(false)
  expect(workflow.on.workflow_dispatch.inputs.diff_base.required).toBe(true)
  const binding = generate.steps.find((step) => step.name === 'Validate immutable source')
  expect(binding.run).toContain('[ "$SOURCE_SHA" = "$GITHUB_SHA" ]')
  expect(binding.run).toContain('[ "$SOURCE_SHA" = "$GITHUB_WORKFLOW_SHA" ]')
  for (const event of ['pull_request', 'workflow_dispatch']) {
    for (const generation of [false, true]) {
      for (const draft of [false, true]) {
        for (const cancelled of [false, true]) {
          const github = { event_name: event, event: { pull_request: { draft } } }
          const inputs = { generation_only: generation }
          expect(
            runInNewContext(workflow.jobs.verify.if.slice(3, -2), {
              cancelled: () => cancelled,
              github,
              inputs
            })
          ).toBe(!cancelled && !draft && !(event === 'workflow_dispatch' && generation))
          expect(
            runInNewContext(workflow.jobs.code_paths.if.slice(3, -2), {
              github,
              inputs
            })
          ).toBe(
            !(event === 'workflow_dispatch' && generation) && (event !== 'pull_request' || !draft)
          )
        }
      }
    }
  }
})
