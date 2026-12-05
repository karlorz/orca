import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const projectDir = resolve(import.meta.dirname, '../..')
const validationPath = join(projectDir, '.github/workflows/fork-mac-validation.yml')
const packagePath = join(projectDir, '.github/workflows/fork-mac-package.yml')
const releasePath = join(projectDir, '.github/workflows/fork-desktop-voice-release.yml')
const validation = parse(readFileSync(validationPath, 'utf8'))
const shared = parse(readFileSync(packagePath, 'utf8'))
const release = parse(readFileSync(releasePath, 'utf8'))
const sourceIf =
  '${{ !inputs.validation || (inputs.validation && inputs.source_patch_proof) }}'
const sourcePatcher = 'config/scripts/app-builder-lib-keychain-partition-list.mjs'
const trustedPatcher =
  '.validation-host/config/scripts/app-builder-lib-keychain-partition-list.mjs'

describe('source-owned patcher proof flag', () => {
  it('defaults false and is passed only by the validation caller', () => {
    const dispatch = validation.on.workflow_dispatch.inputs.source_patch_proof
    expect(dispatch.type).toBe('boolean')
    expect(dispatch.default).toBe(false)
    expect(shared.on.workflow_call.inputs.source_patch_proof.default).toBe(false)
    expect(validation.jobs['validate-mac'].with.validation).toBe(true)
    expect(validation.jobs['validate-mac'].with.source_patch_proof).toBe(
      '${{ inputs.source_patch_proof }}'
    )
    expect(release.jobs['build-mac'].with.source_patch_proof).toBeUndefined()
  })

  it('routes source patcher on release or proof and trusted-host on default validation', () => {
    const steps = shared.jobs.package.steps
    const source = steps.find(
      (step) =>
        step.name === 'Patch app-builder-lib keychain partition-list password from source'
    )
    const trusted = steps.find(
      (step) => step.name === 'Patch app-builder-lib keychain partition-list password'
    )
    expect(source.if).toBe(sourceIf)
    expect(source.run).toBe(`node ${sourcePatcher}`)
    expect(source.run).not.toContain('.validation-host')
    expect(trusted.if).toBe('inputs.validation')
    expect(trusted.run).toContain(`node ${trustedPatcher}`)
    expect(trusted.run).toContain('SOURCE_PATCH_PROOF')
    expect(trusted.run).toContain('trusted-host patcher skipped')
  })

  it('cannot bypass validation dispatch or tag-publication event boundaries', () => {
    const jobIf = shared.jobs.package.if
    expect(jobIf).toContain("github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')")
    expect(jobIf).toContain("inputs.validation && github.event_name == 'workflow_dispatch'")
    expect(jobIf).toContain('inputs.source_patch_proof != true')
    expect(jobIf).toContain(
      'inputs.source_patch_proof != true || (inputs.validation && github.event_name'
    )
    const guard = shared.jobs.package.steps.find(
      (step) => step.name === 'Guard source-owned patcher proof flag'
    )
    expect(guard.run).toContain('source_patch_proof requires validation=true on workflow_dispatch')
    expect(guard.run).toContain(sourcePatcher)
    expect(guard.run).toContain('.repro-host')
    const reject = validation.jobs['reject-proof-with-repro']
    expect(reject.if).toContain('inputs.source_patch_proof')
    expect(reject.if).toContain('inputs.mobile_web_repro')
    expect(reject.steps[0].run).toContain('cannot run with mobile_web_repro')
  })

  it('keeps publication disabled and names the source-owned patcher in evidence', () => {
    const pkg = shared.jobs.package
    expect(pkg.steps.find((step) => step.name === 'Stage mac artifacts').if).toBe(
      '${{ !inputs.validation }}'
    )
    const summary = pkg.steps.find(
      (step) => step.name === 'Record public-safe validation result'
    )
    expect(summary.run).toContain('Patcher: $PATCHER_PATH')
    expect(summary.run).toContain('Source SHA: $SOURCE_SHA')
    expect(summary.run).toContain('Workflow SHA: $WORKFLOW_SHA')
    expect(summary.env.PATCHER_PATH).toContain(sourcePatcher)
    expect(summary.env.PATCHER_PATH).toContain('source-owned')
    expect(readFileSync(packagePath, 'utf8')).toContain('--publish never')
    expect(validation.permissions.contents).toBe('read')
    expect(pkg['runs-on']).toBe('${{ inputs.runner }}')
    expect(validation['run-name']).toContain('mac-source-patch-proof')
    const overlay = pkg.steps.find(
      (step) => step.name === 'Overlay diagnostic verifier onto source'
    )
    expect(overlay).toBeUndefined()
  })
})
