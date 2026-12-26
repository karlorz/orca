import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  importReleaseCheckoutModule,
  releaseModuleExport
} from './release-checkout.ts'
import { CHECKOUT_FORMAT, publishReleaseCheckout } from './release-checkout-publication.ts'
import { ARCHIVE_PATHS, extractReleaseCheckoutTree } from './release-checkout-tree.ts'
import {
  parseReleasePackageImports,
  parseRewrittenModuleSpecifiers,
  resolveHashImportTarget,
  rewriteHashImportsInSource
} from './release-hash-imports.ts'

const SOURCE = `import { isRecord } from '#shared/validation/record'\n`

describe('release hash imports', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function checkout(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'orca-hash-imports-'))
    dirs.push(root)
    for (const [rel, body] of Object.entries(files)) {
      const full = join(root, rel)
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, body)
    }
    return root
  }

  it('maps an exact hash import to a path inside the checkout', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(
      root,
      'src/main/runtime/rpc/methods/orchestration/access/orchestration-method-access.ts'
    )
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    const imports = parseReleasePackageImports({
      imports: { '#shared/validation/record': './src/shared/validation/record.ts' }
    })
    expect(resolveHashImportTarget('#shared/validation/record', imports, root, from)).toBe(
      '../../../../../../shared/validation/record.ts'
    )
  })

  it('maps a #shared/* pattern onto src/shared/*.ts and re-parses the rewritten specifier', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(
      root,
      'src/main/runtime/rpc/methods/orchestration/access/orchestration-method-access.ts'
    )
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(SOURCE, imports, root, from)
    expect(parseRewrittenModuleSpecifiers(from, rewritten)).toEqual([
      '../../../../../../shared/validation/record.ts'
    ])
    expect(rewritten).not.toContain('#shared/validation/record')
  })

  it('leaves export { type T } erased and rewrites mixed runtime re-exports', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const source = [
      "export { type isRecord } from '#shared/validation/record'",
      "export { isRecord, type Unused } from '#shared/validation/record'"
    ].join('\n')
    writeFileSync(from, source)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(source, imports, root, from)
    expect(rewritten).toContain("export { type isRecord } from '#shared/validation/record'")
    expect(rewritten).toContain('from "../shared/validation/record.ts"')
  })

  it('leaves CommonJS require forms and computed import() unchanged with empty and populated maps', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const source = [
      "import { createRequire } from 'node:module'",
      'const specifier = "#shared/validation/record"',
      'void import(specifier)',
      "require('#shared/validation/record')",
      "function require(id: string) { return id }",
      "require('#shared/validation/record')",
      "registry.require.resolve('#shared/validation/record')",
      "factory.createRequire(import.meta.url)('#shared/validation/record')",
      "createRequire(import.meta.url)('#shared/validation/record')",
      "createRequire(otherUrl)('#shared/validation/record')"
    ].join('\n')
    writeFileSync(from, source)
    const empty = parseReleasePackageImports({})
    const populated = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    expect(rewriteHashImportsInSource(source, empty, root, from)).toBe(source)
    expect(rewriteHashImportsInSource(source, populated, root, from)).toBe(source)
  })

  it('rewrites empty import{} / export{} runtime edges in JS and MJS and leaves nonempty type-only edges', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const emptyFrom = join(root, 'src/main/empty.mjs')
    mkdirSync(join(emptyFrom, '..'), { recursive: true })
    const emptySource = [
      "import {} from '#shared/validation/record'",
      "export {} from '#shared/validation/record'"
    ].join('\n')
    writeFileSync(emptyFrom, emptySource)
    const emptyRewritten = rewriteHashImportsInSource(emptySource, imports, root, emptyFrom)
    expect(emptyRewritten).toContain('from "../shared/validation/record.ts"')
    expect(emptyRewritten).not.toContain('#shared/validation/record')

    const jsFrom = join(root, 'src/main/empty.js')
    writeFileSync(jsFrom, emptySource)
    expect(rewriteHashImportsInSource(emptySource, imports, root, jsFrom)).not.toContain(
      '#shared/validation/record'
    )

    const typeFrom = join(root, 'src/main/types-only.ts')
    const typeSource = [
      "import { type isRecord } from '#shared/validation/record'",
      "export { type isRecord } from '#shared/validation/record'"
    ].join('\n')
    writeFileSync(typeFrom, typeSource)
    expect(rewriteHashImportsInSource(typeSource, imports, root, typeFrom)).toBe(typeSource)
  })

  it('rewrites multi-export runtime re-exports and import-equals', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const source = [
      "export { isRecord, type Unused } from '#shared/validation/record'",
      "import record = require('#shared/validation/record')"
    ].join('\n')
    writeFileSync(from, source)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(source, imports, root, from)
    expect(rewritten).toContain('from "../shared/validation/record.ts"')
    expect(rewritten).toContain("require(\"../shared/validation/record.ts\")")
    expect(rewritten).not.toContain('#shared/validation/record')
  })

  it('preserves comments, strings, and erased type-only imports', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const source = [
      "import type { isRecord } from '#shared/validation/record'",
      "const note = \"import { isRecord } from '#shared/validation/record'\"",
      '// import { isRecord } from "#shared/validation/record"',
      "import { isRecord } from '#shared/validation/record'"
    ].join('\n')
    writeFileSync(from, source)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(source, imports, root, from)
    expect(rewritten).toContain("import type { isRecord } from '#shared/validation/record'")
    expect(rewritten).toContain("const note = \"import { isRecord } from '#shared/validation/record'\"")
    expect(rewritten).toContain('// import { isRecord } from "#shared/validation/record"')
    expect(parseRewrittenModuleSpecifiers(from, rewritten).filter((value) => value.startsWith('.'))).toEqual([
      '../shared/validation/record.ts'
    ])
  })

  it('rewrites same-line side-effect imports and leaves commented dynamic imports', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const source =
      "import '#shared/validation/record'; const ready = 1\n" +
      "// import('#shared/validation/record')\n" +
      "void import('#shared/validation/record')\n"
    writeFileSync(from, source)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(source, imports, root, from)
    expect(rewritten).toContain('import "../shared/validation/record.ts"')
    expect(rewritten).toContain("// import('#shared/validation/record')")
    expect(rewritten).toContain('void import("../shared/validation/record.ts")')
  })

  it('rejects unsupported runtime hash template imports and leaves non-hash templates', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const hashTemplate = 'void import(`#shared/${"validation/record"}`)\n'
    writeFileSync(from, hashTemplate)
    expect(() => rewriteHashImportsInSource(hashTemplate, imports, root, from)).toThrow(
      /Unsupported runtime hash import/
    )
    const requireHashTemplate = 'void require(`#shared/${name}`)\n'
    expect(rewriteHashImportsInSource(requireHashTemplate, imports, root, from)).toBe(requireHashTemplate)
    const relativeTemplate = 'void import(`../shared/${name}`)\nvoid require(`../shared/${name}`)\n'
    expect(rewriteHashImportsInSource(relativeTemplate, imports, root, from)).toBe(relativeTemplate)
  })

  it('rewrites TSX and runtime import-equals, preserves CJS require, and leaves type expressions', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const tsxFrom = join(root, 'src/main/x.tsx')
    mkdirSync(join(tsxFrom, '..'), { recursive: true })
    const tsxSource = [
      "import { isRecord } from '#shared/validation/record'",
      'export const node = <span>{String(isRecord)}</span>'
    ].join('\n')
    writeFileSync(tsxFrom, tsxSource)
    const tsxRewritten = rewriteHashImportsInSource(tsxSource, imports, root, tsxFrom)
    expect(tsxRewritten).toContain('from "../shared/validation/record.ts"')
    expect(tsxRewritten).toContain('export const node = <span>{String(isRecord)}</span>')

    const cjsFrom = join(root, 'src/main/x.cjs')
    const cjsSource = "module.exports = require('#shared/validation/record')\n"
    writeFileSync(cjsFrom, cjsSource)
    expect(rewriteHashImportsInSource(cjsSource, imports, root, cjsFrom)).toBe(cjsSource)

    const equalsFrom = join(root, 'src/main/equals.ts')
    const equalsSource = [
      "import record = require('#shared/validation/record')",
      "import type typed = require('#shared/validation/record')",
      "type Rec = typeof import('#shared/validation/record')"
    ].join('\n')
    writeFileSync(equalsFrom, equalsSource)
    const equalsRewritten = rewriteHashImportsInSource(equalsSource, imports, root, equalsFrom)
    expect(equalsRewritten).toContain("require(\"../shared/validation/record.ts\")")
    expect(equalsRewritten).toContain("import type typed = require('#shared/validation/record')")
    expect(equalsRewritten).toContain("typeof import('#shared/validation/record')")
  })

  it('rejects traversal in the matched star', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    const imports = parseReleasePackageImports({ imports: { '#shared/*': './src/shared/*.ts' } })
    expect(() =>
      resolveHashImportTarget('#shared/../main/secret', imports, root, from)
    ).toThrow(/traversal rejected/)
  })

  it('rejects a target that leaves the checkout', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    const imports = parseReleasePackageImports({
      imports: { '#shared/validation/record': './../outside.ts' }
    })
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', imports, root, from)
    ).toThrow(/external or unsupported|escaped checkout/)
  })

  it('rejects a missing mapping instead of loading the current tree', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    const imports = parseReleasePackageImports({ imports: { '#other/*': './src/other/*.ts' } })
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', imports, root, from)
    ).toThrow(/no imports mapping/)
  })

  it('rejects unsupported conditional import targets', () => {
    expect(() =>
      parseReleasePackageImports({
        imports: { '#shared/validation/record': { default: './src/shared/validation/record.ts' } }
      })
    ).toThrow(/unsupported conditional/)
  })

  it('rejects #/ keys and exact-key star targets', () => {
    expect(() => parseReleasePackageImports({ imports: { '#/': './src/shared/x.ts' } })).toThrow(
      /not a supported hash specifier/
    )
    expect(() =>
      parseReleasePackageImports({
        imports: { '#shared/validation/record': './src/shared/*.ts' }
      })
    ).toThrow(/exact key must not have a star target/)
  })

  it('rejects multiple stars in a glob target', () => {
    expect(() =>
      parseReleasePackageImports({
        imports: { '#shared/*': './src/*/*.ts' }
      })
    ).toThrow(/multiple stars/)
  })

  it('emits JSON string literals for quote-bearing filenames and re-parses them', () => {
    const root = checkout({ 'src/shared/re"cord.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    const source = "import { isRecord } from '#shared/re\"cord'\n"
    writeFileSync(from, source)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(source, imports, root, from)
    expect(parseRewrittenModuleSpecifiers(from, rewritten)).toEqual(['../shared/re"cord.ts'])
  })

  it('rejects a missing target file', () => {
    const root = checkout({ 'src/main/x.ts': SOURCE })
    const from = join(root, 'src/main/x.ts')
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', imports, root, from)
    ).toThrow(/missing in checkout/)
  })

  it('rejects a directory target', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    mkdirSync(join(root, 'src/shared/dir'), { recursive: true })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    const imports = parseReleasePackageImports({
      imports: { '#shared/validation/record': './src/shared/dir' }
    })
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', imports, root, from)
    ).toThrow(/directory/)
  })

  it('rejects a leaf symlink that escapes the checkout', () => {
    const root = checkout({ 'src/main/x.ts': SOURCE })
    const outside = mkdtempSync(join(tmpdir(), 'orca-hash-outside-'))
    dirs.push(outside)
    writeFileSync(join(outside, 'record.ts'), 'export const isRecord = 1\n')
    mkdirSync(join(root, 'src/shared/validation'), { recursive: true })
    symlinkSync(join(outside, 'record.ts'), join(root, 'src/shared/validation/record.ts'))
    const from = join(root, 'src/main/x.ts')
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', imports, root, from)
    ).toThrow(/escaped checkout/)
  })

  it('rejects an intermediate symlink that escapes the checkout', () => {
    const root = checkout({ 'src/main/x.ts': SOURCE })
    const outside = mkdtempSync(join(tmpdir(), 'orca-hash-outside-'))
    dirs.push(outside)
    mkdirSync(join(outside, 'validation'), { recursive: true })
    writeFileSync(join(outside, 'validation/record.ts'), 'export const isRecord = 1\n')
    mkdirSync(join(root, 'src'), { recursive: true })
    symlinkSync(outside, join(root, 'src/shared'))
    const from = join(root, 'src/main/x.ts')
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', imports, root, from)
    ).toThrow(/escaped checkout/)
  })

  it('emits relocation-safe relative paths after an aliased root is renamed', () => {
    const physical = checkout({
      'src/shared/validation/record.ts': 'export const isRecord = 1\n',
      'src/main/x.ts': SOURCE
    })
    const aliasDir = mkdtempSync(join(tmpdir(), 'orca-hash-alias-'))
    dirs.push(aliasDir)
    const alias = join(aliasDir, 'root')
    symlinkSync(physical, alias)
    const imports = parseReleasePackageImports({
      imports: { '#shared/*': './src/shared/*.ts' }
    })
    const rewritten = rewriteHashImportsInSource(SOURCE, imports, alias, join(alias, 'src/main/x.ts'))
    const moved = `${physical}-moved`
    renameSync(physical, moved)
    dirs.push(moved)
    writeFileSync(join(moved, 'src/main/x.ts'), rewritten)
    expect(parseRewrittenModuleSpecifiers(join(moved, 'src/main/x.ts'), rewritten)).toEqual([
      '../shared/validation/record.ts'
    ])
    expect(existsSync(join(moved, 'src/shared/validation/record.ts'))).toBe(true)
  })

  it('leaves an old release without imports unchanged when the source has no hash specifiers', () => {
    const imports = parseReleasePackageImports({})
    expect(imports.size).toBe(0)
    const source = "import { types } from 'node:util'\n"
    expect(rewriteHashImportsInSource(source, imports, '/checkout', '/checkout/src/main/x.ts')).toBe(
      source
    )
  })

  it('refuses a hash specifier when the old release has no imports map', () => {
    const root = checkout({ 'src/shared/validation/record.ts': 'export const isRecord = 1\n' })
    const from = join(root, 'src/main/x.ts')
    mkdirSync(join(from, '..'), { recursive: true })
    writeFileSync(from, SOURCE)
    expect(() =>
      resolveHashImportTarget('#shared/validation/record', parseReleasePackageImports({}), root, from)
    ).toThrow(/no imports mapping/)
  })

  it('Git extract: loaded committed export after publication rename; dirty tree stays dirty; this does not qualify materializeReleaseCheckout shared format-root', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'orca-hash-git-'))
    dirs.push(repo)
    execFileSync('git', ['init'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'e2e'], { cwd: repo })
    for (const path of ARCHIVE_PATHS) {
      mkdirSync(join(repo, path), { recursive: true })
      writeFileSync(join(repo, path, '.keep.ts'), 'export {}\n')
    }
    mkdirSync(join(repo, 'src/shared/terminal/stream'), { recursive: true })
    writeFileSync(join(repo, 'src/shared/terminal/stream/terminal-stream-protocol.ts'), 'export {}\n')
    mkdirSync(join(repo, 'src/shared/validation'), { recursive: true })
    writeFileSync(
      join(repo, 'package.json'),
      `${JSON.stringify({ imports: { '#shared/*': './src/shared/*.ts' } }, null, 2)}\n`
    )
    writeFileSync(
      join(repo, 'src/shared/validation/record.ts'),
      "export const marker = 'committed'\nexport function isRecord() { return true }\n"
    )
    writeFileSync(
      join(repo, 'src/main/x.ts'),
      "import { marker } from '#shared/validation/record'\nexport { marker }\n"
    )
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'release'], { cwd: repo })
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
    writeFileSync(
      join(repo, 'package.json'),
      `${JSON.stringify({ imports: { '#shared/*': './src/WRONG/*.ts' } }, null, 2)}\n`
    )
    writeFileSync(
      join(repo, 'src/shared/validation/record.ts'),
      "export const marker = 'dirty'\nexport function isRecord() { return false }\n"
    )
    const published = mkdtempSync(join(tmpdir(), 'orca-hash-published-'))
    dirs.push(published)
    await publishReleaseCheckout({
      root: published,
      ref: 'test',
      commit,
      populateStaging: async (staging) => {
        await extractReleaseCheckoutTree(repo, staging, commit, true)
      }
    })
    const rewritten = readFileSync(join(published, 'src/main/x.ts'), 'utf8')
    expect(parseRewrittenModuleSpecifiers(join(published, 'src/main/x.ts'), rewritten)).toEqual([
      '../shared/validation/record.ts'
    ])
    expect(rewritten).not.toContain('WRONG')
    const loaded = await importReleaseCheckoutModule(
      { ref: 'test', commit, label: 'git-extract', root: published },
      'src/main/x.ts'
    )
    expect(releaseModuleExport<string>(loaded, 'marker')).toBe('committed')
    const dirty = await importReleaseCheckoutModule(
      { ref: 'dirty', commit: 'working-tree', label: 'dirty', root: repo },
      'src/shared/validation/record.ts'
    )
    expect(releaseModuleExport<string>(dirty, 'marker')).toBe('dirty')
  })

  it('rebuilds a valid format-10 surface at a fixed temp root and reuses format-11; this does not qualify materializeReleaseCheckout shared format-root', async () => {
    const protocol = (staging: string) => {
      mkdirSync(join(staging, 'src/shared/terminal/stream'), { recursive: true })
      writeFileSync(join(staging, 'src/shared/terminal/stream/terminal-stream-protocol.ts'), 'export {}\n')
    }
    const format10 = mkdtempSync(join(tmpdir(), 'orca-hash-format10-'))
    dirs.push(format10)
    protocol(format10)
    writeFileSync(
      join(format10, 'checkout-stamp.json'),
      `${JSON.stringify({ commit: 'abc', format: 10 }, null, 2)}\n`
    )
    writeFileSync(join(format10, 'stale.txt'), 'format-10')
    let rebuilt = 0
    await publishReleaseCheckout({
      root: format10,
      ref: 'test',
      commit: 'abc',
      populateStaging: async (staging) => {
        rebuilt += 1
        protocol(staging)
      }
    })
    expect(rebuilt).toBe(1)
    expect(JSON.parse(readFileSync(join(format10, 'checkout-stamp.json'), 'utf8')).format).toBe(11)
    expect(existsSync(join(format10, 'stale.txt'))).toBe(false)

    const format11 = mkdtempSync(join(tmpdir(), 'orca-hash-format11-'))
    dirs.push(format11)
    let populated = 0
    const populate = async (staging: string) => {
      populated += 1
      protocol(staging)
    }
    await publishReleaseCheckout({
      root: format11,
      ref: 'test',
      commit: 'def',
      populateStaging: populate
    })
    await publishReleaseCheckout({
      root: format11,
      ref: 'test',
      commit: 'def',
      populateStaging: populate
    })
    expect(populated).toBe(1)
    expect(CHECKOUT_FORMAT).toBe(11)
  })
})
