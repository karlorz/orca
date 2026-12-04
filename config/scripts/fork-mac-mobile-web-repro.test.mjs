import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const projectDir = resolve(import.meta.dirname, '../..')
const workflowPath = join(projectDir, '.github/workflows/fork-mac-validation.yml')
const workflow = parse(readFileSync(workflowPath, 'utf8'))
const repro = workflow.jobs['mobile-web-repro']
const tests = workflow.jobs['mobile-web-repro-tests']
const reproYaml = JSON.stringify(repro)
const testsYaml = JSON.stringify(tests)

describe('fork mac mobile-web repro diagnostic', () => {
  it('is a macos-15 dispatch path on the existing validation workflow', () => {
    expect(workflow.on.workflow_dispatch.inputs.mobile_web_repro.type).toBe('boolean')
    expect(workflow.on.workflow_dispatch.inputs.mobile_web_repro.default).toBe(false)
    expect(workflow.on.workflow_dispatch.inputs.repro_correlation.type).toBe('string')
    expect(workflow.on.workflow_dispatch.inputs.repro_correlation.default).toBe('')
    expect(repro['runs-on']).toBe('macos-15')
    expect(repro.if).toContain('inputs.mobile_web_repro == true')
    expect(workflow.jobs.admit.if).toContain('inputs.mobile_web_repro != true')
    expect(workflow.jobs['orcad-template'].if).toContain('inputs.mobile_web_repro != true')
    expect(workflow.jobs['validate-mac'].if).toContain('inputs.mobile_web_repro != true')
    expect(workflow['run-name']).toContain('mac-mobile-web-repro')
    expect(workflow['run-name']).toContain('inputs.repro_correlation')
    expect(workflow['run-name']).toContain('github.workflow')
  })

  it('uses the production mac package install and build:desktop path without signing', () => {
    const widen = repro.steps.find(
      (step) => step.name === 'Widen CPU variants for mac x64 and arm64'
    )
    expect(widen.run).toBe(
      'pnpm install --frozen-lockfile --ignore-scripts --cpu=current,x64,arm64'
    )
    const build = repro.steps.find((step) => step.name === 'Build app inputs')
    expect(build.run).toContain('pnpm run build:desktop')
    expect(build.run).not.toContain('build:computer-macos')
    expect(build.run).not.toContain('electron-builder')
    expect(build['continue-on-error']).toBeUndefined()
    expect(build.env.ORCA_FORK_VOICE_BUILD).toBe('1')
    expect(build.env.ORCA_BUILD_COMMIT).toBe('${{ inputs.source_sha }}')
    expect(reproYaml).not.toContain('ORCA_FORK_CSC')
    expect(reproYaml).not.toContain('secrets')
    expect(build.run).not.toContain('||')
    expect(build.run).not.toContain('warmup')
    const install = repro.steps.filter((step) =>
      String(step.uses ?? '').includes('install-node-dependencies')
    )
    expect(install).toHaveLength(1)
    expect(install[0].with).toBeUndefined()
  })

  it('overlays the diagnostic verifier onto the immutable source SHA and retains evidence', () => {
    const overlay = repro.steps.find(
      (step) => step.name === 'Overlay diagnostic verifier onto source'
    )
    expect(overlay.run).toContain('verify-mobile-web-app-bundle.mjs')
    expect(overlay.run).toContain('mobile-web-repro-evidence.mjs')
    expect(overlay.run).toContain('test "$WORKFLOW_SHA" = "$GITHUB_SHA_VALUE"')
    expect(repro.env.MOBILE_WEB_REPRO_EVIDENCE_DIR).toBeUndefined()
    expect(repro.steps[0].run).toContain('MOBILE_WEB_REPRO_EVIDENCE_DIR=$RUNNER_TEMP/mobile-web-repro-evidence')
    expect(repro.env.MOBILE_WEB_REPRO_CORRELATION).toBe('${{ inputs.repro_correlation }}')
    const upload = repro.steps.find((step) => step.uses === 'actions/upload-artifact@v7')
    expect(upload.if).toBe('always()')
    expect(upload.with.name).toBe('mobile-web-repro-evidence-${{ inputs.repro_correlation }}')
    expect(upload.with['retention-days']).toBe(14)
    expect(upload.with['if-no-files-found']).toBe('warn')
  })

  it('runs focused evidence and workflow tests on a bounded Linux lane', () => {
    expect(tests['runs-on']).toBe('ubuntu-24.04')
    expect(tests['timeout-minutes']).toBe(15)
    expect(tests.if).toContain('inputs.mobile_web_repro == true')
    expect(testsYaml).not.toContain('ORCA_FORK_CSC')
    expect(testsYaml).not.toContain('secrets')
    const run = tests.steps.find(
      (step) => step.name === 'Run focused mobile-web repro evidence and workflow tests'
    )
    expect(run.run).toContain('mobile-web-repro-evidence.test.mjs')
    expect(run.run).toContain('fork-mac-mobile-web-repro.test.mjs')
    expect(run.run).toContain('pnpm exec vitest run')
    expect(run.run).not.toContain('pnpm test ')
    expect(run.run).not.toContain('||')
  })
})
