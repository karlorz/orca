import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { resolveOxlintInvocation } from './oxlint-cli-invocation.mjs'
import { batchPaths } from '../ci/main-push-lint/oxlint-batches.mjs'

function parseOxlintOutput(stdout, label) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start === -1 || end === -1) {
    throw new Error(`${label} did not return Oxlint JSON output.`)
  }
  return JSON.parse(stdout.slice(start, end + 1))
}

export function runOxlintScan(root, scan, files) {
  const { command, prefixArgs } = resolveOxlintInvocation(root)
  return batchPaths(files).flatMap((batch) => {
    const result = spawnSync(
      command,
      [...prefixArgs, ...scan.args, '--format', 'json', '--', ...batch],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 128 * 1024 * 1024,
        windowsHide: true
      }
    )
    if (result.error) {
      throw result.error
    }
    if (result.signal || (result.status !== 0 && result.status !== 1) || !result.stdout.trim()) {
      process.stderr.write(result.stderr ?? '')
      throw new Error(`${scan.label} failed before completing diagnostics.`)
    }
    return parseOxlintOutput(result.stdout, scan.label).diagnostics ?? []
  })
}
