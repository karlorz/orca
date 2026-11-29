import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { runAstGrepScan, runOxlintScan } from './check-changed-code-quality.mjs'

it('keeps every finding when changed paths exceed the operating system argument limit', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'orca-scan-batches-'))
  try {
    symlinkSync(
      path.join(process.cwd(), 'node_modules'),
      path.join(root, 'node_modules'),
      'junction'
    )
    mkdirSync(path.join(root, 'config', 'rules'), { recursive: true })
    writeFileSync(path.join(root, 'config', 'sgconfig.yml'), 'ruleDirs: [rules]\n')
    writeFileSync(
      path.join(root, 'config', 'rules', 'debugger.yml'),
      [
        'id: no-debugger',
        'language: TypeScript',
        'severity: error',
        'message: Debugger statement',
        'rule:',
        '  pattern: debugger;',
        ''
      ].join('\n')
    )
    writeFileSync(
      path.join(root, 'oxlint.json'),
      JSON.stringify({
        rules: { 'eslint/no-debugger': 'error' }
      })
    )
    const files = Array.from(
      { length: 4000 },
      (_, index) => `source-${String(index).padStart(4, '0')}-${'x'.repeat(70)}.ts`
    )
    for (const file of files) {
      writeFileSync(path.join(root, file), 'debugger;\n')
    }
    const lint = runOxlintScan(
      root,
      {
        label: 'batch regression',
        args: ['--config', 'oxlint.json']
      },
      files
    )
    expect(
      new Set(lint.filter((d) => d.code === 'eslint(no-debugger)').map((d) => d.filename))
    ).toEqual(new Set(files))
    const structural = runAstGrepScan(root, files)
    expect(new Set(structural.map((d) => d.filename))).toEqual(new Set(files))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
