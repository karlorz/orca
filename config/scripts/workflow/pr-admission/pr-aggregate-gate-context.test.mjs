import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import {
  aggregateEnvironment,
  aggregateJob,
  aggregateNeeds,
  aggregateRequiredJobs,
  aggregateShell,
  aggregateShouldRun,
  aggregateWorkflow,
  compileAggregateExpression
} from './pr-aggregate-gate-context.mjs'

function context(event, draft, inputs) {
  return {
    github: {
      event_name: event,
      event: event === 'pull_request' ? { pull_request: { draft } } : {}
    },
    ...(inputs === undefined ? {} : { inputs })
  }
}

for (const event of ['pull_request', 'workflow_dispatch']) {
  for (const draft of [false, true]) {
    for (const inputs of [undefined, {}, { generation_only: false }, { generation_only: true }]) {
      for (const cancelled of [false, true]) {
        it(`evaluates ${event}, draft=${draft}, inputs=${JSON.stringify(inputs)}, cancelled=${cancelled}`, () => {
          const expected =
            !cancelled &&
            !(event === 'pull_request' && draft) &&
            !(event === 'workflow_dispatch' && inputs?.generation_only === true)
          expect(aggregateShouldRun(context(event, draft, inputs), cancelled).coerceString()).toBe(
            String(expected)
          )
        })
      }
    }
  }
}

it('uses explicit defaults for missing or undefined input objects', () => {
  const ctx = context('workflow_dispatch', false, undefined)
  expect(aggregateShouldRun({ ...ctx, inputs: undefined }).coerceString()).toBe('true')
  expect(aggregateShouldRun({ ...ctx, inputs: null }).coerceString()).toBe('true')
})

it('evaluates an explicitly absent dispatch mode as full validation', () => {
  expect(aggregateShouldRun(context('workflow_dispatch', false, undefined)).coerceString()).toBe(
    'true'
  )
  expect(
    aggregateShouldRun(
      context('workflow_dispatch', false, { generation_only: true, format_feature: true })
    ).coerceString()
  ).toBe('false')
})

function gate(needs) {
  const result = spawnSync('bash', ['-e', '-c', aggregateShell.run], {
    encoding: 'utf8',
    env: { ...process.env, ...aggregateEnvironment(needs) }
  })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  return result
}

it('retains successful full and docs-only aggregate outcomes', () => {
  expect(gate(aggregateNeeds('true', { wsl_source_changed: 'true' })).status).toBe(0)
  expect(gate(aggregateNeeds('false')).status).toBe(0)
})

for (const job of aggregateRequiredJobs) {
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    it(`refuses selected ${job} result ${JSON.stringify(result)}`, () => {
      const needs = aggregateNeeds('true', { wsl_source_changed: 'true' })
      needs[job].result = result
      expect(gate(needs).status).not.toBe(0)
    })
  }
}

it('refuses an unsuccessful routing guard and missing selection values', () => {
  const failedGuard = aggregateNeeds()
  failedGuard.code_paths.result = 'failure'
  expect(gate(failedGuard).status).not.toBe(0)
  for (const field of ['static_analysis', 'typecheck', 'test', 'wsl_source_changed']) {
    const needs = aggregateNeeds('true', { wsl_source_changed: 'true' })
    delete needs.code_paths.outputs[field]
    expect(gate(needs).status).not.toBe(0)
  }
})

it('refuses an unselected required job that unexpectedly ran', () => {
  const needs = aggregateNeeds('false')
  needs.typecheck.result = 'success'
  expect(gate(needs).status).not.toBe(0)
})

it('keeps formatting optional and confined to generation-only artifacts', () => {
  const workflow = aggregateWorkflow
  const generate = workflow.jobs.generate_guides
  expect(workflow.on.workflow_dispatch.inputs.format_feature).toEqual({
    description: 'Format the reviewed feature paths only within generation-only artifacts.',
    required: false,
    type: 'boolean',
    default: false
  })
  expect(generate.if).toBe("github.event_name == 'workflow_dispatch' && inputs.generation_only")
  expect(generate.env.FORMAT_FEATURE).toBe("${{ inputs.format_feature && 'true' || 'false' }}")
  const eligible = compileAggregateExpression(generate.if, ['github', 'inputs'])
  const routesFull = compileAggregateExpression(workflow.jobs.code_paths.if, ['github', 'inputs'])
  const refusesFormat = compileAggregateExpression(workflow.jobs.code_paths.steps[0].if, [
    'github',
    'inputs'
  ])
  for (const generation of [false, true]) {
    for (const format of [false, true]) {
      const ctx = context('workflow_dispatch', false, {
        generation_only: generation,
        format_feature: format
      })
      expect(eligible(ctx).coerceString()).toBe(String(generation))
      expect(aggregateShouldRun(ctx).coerceString()).toBe(String(!generation))
      expect(routesFull(ctx).coerceString()).toBe(String(!generation))
      expect(refusesFormat(ctx).coerceString()).toBe(String(format))
    }
  }
  const refusal = workflow.jobs.code_paths.steps[0]
  expect(refusal.name).toBe('Refuse feature formatting outside generation-only mode')
  expect(refusal.if).toBe("github.event_name == 'workflow_dispatch' && inputs.format_feature")
  expect(refusal.run).toContain('exit 1')
  expect(aggregateJob.needs).not.toContain('generate_guides')
  expect(aggregateJob['continue-on-error']).toBeUndefined()
})

it('retains immutable identity, artifact scope guards and separate formatter inventories', () => {
  const job = aggregateWorkflow.jobs.generate_guides
  const binding = job.steps.find((step) => step.name === 'Validate immutable source')
  expect(binding.run).toContain('[ "$SOURCE_SHA" = "$GITHUB_SHA" ]')
  expect(binding.run).toContain('[ "$SOURCE_SHA" = "$GITHUB_WORKFLOW_SHA" ]')
  const step = job.steps.find((entry) => entry.run?.includes('feature_outputs=('))
  expect(step.run).toContain('git diff --cached --exit-code')
  expect(step.run).toContain('git ls-files --others --exclude-standard')
  expect(step.run).toContain('git diff --no-ext-diff --exit-code -- . "${exclusions[@]}"')
  expect(step.run).toContain('[ -f "$file" ] && [ ! -L "$file" ]')
  expect(step.run).toContain('[ -z "$(git diff --summary)" ]')
  expect(step.run).toContain('feature-output-sha256.txt')
  expect(step.run).toContain('evaluator-output-sha256.txt')
  expect(step.run).toContain('guide-output-sha256.txt')
  expect(step.run).toContain('if [ "$FORMAT_FEATURE" = true ]; then')
  expect(step.run).toContain('outputs+=("${feature_outputs[@]}" "${evaluator_outputs[@]}")')
  expect(step.run).toContain('git diff --no-ext-diff --binary -- "${outputs[@]}"')
  expect(step.run).toContain('git diff --name-only -- "${outputs[@]}"')
  expect(step.run).toContain('sha256sum "${outputs[@]}"')
  expect(step.run).not.toContain('lazy-rpc-method-groups.ts')
  const featurePaths = step.run
    .match(/feature_outputs=\(\n([\s\S]*?)\n\s*\)/)[1]
    .trim()
    .split(/\s+/)
  expect(featurePaths).toHaveLength(18)
  expect(new Set(featurePaths).size).toBe(18)
  const evaluatorPaths = step.run
    .match(/evaluator_outputs=\(\n([\s\S]*?)\n\s*\)/)[1]
    .trim()
    .split(/\s+/)
  expect(evaluatorPaths).toEqual([
    'config/scripts/workflow/pr-admission/pr-aggregate-gate-context.mjs',
    'config/scripts/workflow/pr-admission/pr-aggregate-gate-context.test.mjs'
  ])
})
