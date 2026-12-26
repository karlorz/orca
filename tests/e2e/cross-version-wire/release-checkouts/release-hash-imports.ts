import { lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import ts from 'typescript-api'

/** Node `#` import specifiers to `./` targets after rejecting conditionals. */
export type HashImportMap = Map<string, string>

type HashLiteralSpan = {
  start: number
  end: number
  specifier: string
}

type ParseDiagnosticHost = {
  parseDiagnostics: readonly unknown[]
}

function isParseDiagnosticHost(value: unknown): value is ParseDiagnosticHost {
  if (typeof value !== 'object' || value === null || !('parseDiagnostics' in value)) {
    return false
  }
  return Array.isArray(value.parseDiagnostics)
}

function parseDiagnosticsOf(sourceFile: ts.SourceFile): readonly unknown[] {
  if (!isParseDiagnosticHost(sourceFile)) {
    throw new Error('typescript-api SourceFile parse diagnostics are unavailable')
  }
  return sourceFile.parseDiagnostics
}

function scriptKindFor(filename: string): ts.ScriptKind {
  if (filename.endsWith('.tsx')) {
    return ts.ScriptKind.TSX
  }
  if (filename.endsWith('.jsx')) {
    return ts.ScriptKind.JSX
  }
  if (filename.endsWith('.js') || filename.endsWith('.mjs') || filename.endsWith('.cjs')) {
    return ts.ScriptKind.JS
  }
  return ts.ScriptKind.TS
}

function unwrap(node: ts.Node): ts.Node {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isAwaitExpression(node)
  ) {
    node = node.expression
  }
  return node
}

function literalString(node: ts.Node | undefined): string | null {
  if (!node) {
    return null
  }
  node = unwrap(node)
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null
}

function wholeLiteralRange(sourceFile: ts.SourceFile, node: ts.Node): { start: number; end: number } {
  return { start: node.getStart(sourceFile), end: node.getEnd() }
}

export function parseReleasePackageImports(manifest: unknown): HashImportMap {
  const result: HashImportMap = new Map()
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Release package.json must be an object')
  }
  if (!('imports' in manifest) || manifest.imports == null) {
    return result
  }
  const imports = manifest.imports
  if (typeof imports !== 'object' || Array.isArray(imports)) {
    throw new Error('Release package.json imports must be an object of string targets')
  }
  for (const [key, value] of Object.entries(imports)) {
    if (!key.startsWith('#') || key === '#' || key.startsWith('#/')) {
      throw new Error(`Release imports key ${JSON.stringify(key)} is not a supported hash specifier`)
    }
    const stars = key.split('*').length - 1
    if (stars > 1 || (stars === 1 && !key.endsWith('/*'))) {
      throw new Error(`Release imports key ${JSON.stringify(key)} has an unsupported glob shape`)
    }
    if (typeof value !== 'string') {
      throw new Error(
        `Release import ${JSON.stringify(key)} uses unsupported conditional or non-string target`
      )
    }
    if (!key.endsWith('/*') && value.includes('*')) {
      throw new Error(`Release import ${JSON.stringify(key)} exact key must not have a star target`)
    }
    if ((value.split('*').length - 1) > 1) {
      throw new Error(`Release import ${JSON.stringify(key)} target has multiple stars`)
    }
    if (stars === 1 && !value.includes('*')) {
      throw new Error(`Release import ${JSON.stringify(key)} glob target has no *`)
    }
    result.set(key, value)
  }
  return result
}

function relativeSpecifier(fromDirectory: string, absolute: string): string {
  const relativePath = relative(fromDirectory, absolute).split('\\').join('/')
  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`
}

function mappedTarget(specifier: string, imports: HashImportMap): string {
  const exact = imports.get(specifier)
  if (exact !== undefined) {
    return exact
  }
  let bestKey = ''
  let star = ''
  for (const key of imports.keys()) {
    if (!key.endsWith('/*')) {
      continue
    }
    const prefix = key.slice(0, -1)
    if (specifier.startsWith(prefix) && specifier.length > prefix.length && key.length >= bestKey.length) {
      bestKey = key
      star = specifier.slice(prefix.length)
    }
  }
  if (!bestKey) {
    throw new Error(`Release package.json has no imports mapping for ${specifier}`)
  }
  const pattern = imports.get(bestKey)
  if (pattern === undefined || !pattern.includes('*')) {
    throw new Error(`Release import ${bestKey} glob target has no *`)
  }
  if (
    star.includes('\\') ||
    star.includes('\0') ||
    star.includes('*') ||
    star.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error(`Hash import ${specifier} traversal rejected`)
  }
  return pattern.replace('*', star)
}

function physicalCheckoutRoot(checkoutRoot: string): string {
  const stats = lstatSync(checkoutRoot)
  if (!stats.isDirectory() && !stats.isSymbolicLink()) {
    throw new Error('Checkout root must be a directory')
  }
  return realpathSync(checkoutRoot)
}

function assertRegularFileInside(rootReal: string, absolute: string, specifier: string): string {
  let leaf: ReturnType<typeof lstatSync>
  try {
    leaf = lstatSync(absolute)
  } catch {
    throw new Error(`Release import ${specifier} target missing in checkout`)
  }
  if (leaf.isDirectory()) {
    throw new Error(`Release import ${specifier} target is a directory`)
  }
  let targetReal: string
  try {
    targetReal = realpathSync(absolute)
  } catch {
    throw new Error(`Release import ${specifier} target missing in checkout`)
  }
  const inside = relative(rootReal, targetReal)
  if (inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside)) {
    throw new Error(`Release import ${specifier} escaped checkout`)
  }
  const targetStats = statSync(targetReal)
  if (!targetStats.isFile()) {
    throw new Error(`Release import ${specifier} target is not a regular file`)
  }
  return targetReal
}

export function resolveHashImportTarget(
  specifier: string,
  imports: HashImportMap,
  checkoutRoot: string,
  fromFile: string
): string {
  if (!specifier.startsWith('#') || specifier === '#' || specifier.startsWith('#/')) {
    throw new Error(`Not a hash specifier: ${specifier}`)
  }
  if (imports.size === 0) {
    throw new Error(`Release package.json has no imports mapping for ${specifier}`)
  }
  const target = mappedTarget(specifier, imports)
  if (
    !target.startsWith('./') ||
    target.includes('\\') ||
    target.includes('://') ||
    target.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`Release import ${specifier} target is external or unsupported: ${target}`)
  }
  const rootReal = physicalCheckoutRoot(checkoutRoot)
  const absolute = resolve(rootReal, target)
  const targetReal = assertRegularFileInside(rootReal, absolute, specifier)
  const fromDirectory = realpathSync(dirname(fromFile))
  return relativeSpecifier(fromDirectory, targetReal)
}

function isRuntimeImportDeclaration(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause
  if (!clause) {
    return true
  }
  if (clause.isTypeOnly) {
    return false
  }
  const named = clause.namedBindings
  if (clause.name) {
    return true
  }
  if (named && ts.isNamespaceImport(named)) {
    return true
  }
  if (named && ts.isNamedImports(named)) {
    if (named.elements.length === 0) {
      return true
    }
    return named.elements.some((element) => !element.isTypeOnly)
  }
  return false
}

function isRuntimeExportDeclaration(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) {
    return false
  }
  const clause = node.exportClause
  if (!clause) {
    return true
  }
  if (ts.isNamespaceExport(clause)) {
    return true
  }
  if (ts.isNamedExports(clause)) {
    if (clause.elements.length === 0) {
      return true
    }
    return clause.elements.some((element) => !element.isTypeOnly)
  }
  return true
}

function hashTemplateHead(node: ts.Node | undefined): boolean {
  if (!node) {
    return false
  }
  const unwrapped = unwrap(node)
  return ts.isTemplateExpression(unwrapped) && unwrapped.head.text.startsWith('#')
}

function pushLiteral(
  sourceFile: ts.SourceFile,
  node: ts.Node | undefined,
  spans: HashLiteralSpan[],
  unsupported: string
): void {
  if (!node) {
    throw new Error(unsupported)
  }
  const unwrapped = unwrap(node)
  const specifier = literalString(unwrapped)
  if (specifier === null) {
    throw new Error(unsupported)
  }
  if (!specifier.startsWith('#')) {
    return
  }
  const range = wholeLiteralRange(sourceFile, unwrapped)
  spans.push({ ...range, specifier })
}

/**
 * Collect `#` string / no-substitution literals on runtime import, export, runtime
 * import-equals, and the `import()` keyword only. `require`, `module.require`,
 * `require.resolve`, and `createRequire` calls, including literal hash arguments, stay
 * unchanged: those CommonJS forms and computed or aliased hash loading are UNQUALIFIED.
 * Hash templates throw only on `import()`.
 */
export function collectRuntimeHashLiteralSpans(filename: string, source: string): HashLiteralSpan[] {
  const sourceFile = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filename)
  )
  if (parseDiagnosticsOf(sourceFile).length > 0) {
    throw new Error(`Cannot parse ${filename}; hash-import rewrite must not skip it.`)
  }
  const spans: HashLiteralSpan[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (isRuntimeImportDeclaration(node)) {
        pushLiteral(sourceFile, node.moduleSpecifier, spans, 'Unsupported runtime hash import declaration')
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (isRuntimeExportDeclaration(node)) {
        pushLiteral(sourceFile, node.moduleSpecifier, spans, 'Unsupported runtime hash re-export')
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      pushLiteral(
        sourceFile,
        node.moduleReference.expression,
        spans,
        'Unsupported runtime hash import-equals'
      )
    } else if (ts.isCallExpression(node) && unwrap(node.expression).kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0]
      if (hashTemplateHead(arg)) {
        throw new Error('Unsupported runtime hash import')
      }
      const specifier = literalString(arg)
      if (arg && specifier !== null && specifier.startsWith('#')) {
        const unwrapped = unwrap(arg)
        spans.push({ ...wholeLiteralRange(sourceFile, unwrapped), specifier })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return dedupeLiteralSpans(spans)
}

function dedupeLiteralSpans(spans: HashLiteralSpan[]): HashLiteralSpan[] {
  const ordered = [...spans].sort((left, right) => left.start - right.start || left.end - right.end)
  const unique: HashLiteralSpan[] = []
  for (const span of ordered) {
    const previous = unique[unique.length - 1]
    if (!previous) {
      unique.push(span)
      continue
    }
    if (previous.start === span.start && previous.end === span.end) {
      if (previous.specifier !== span.specifier) {
        throw new Error(
          `Conflicting hash import replacements at ${span.start}:${span.end}`
        )
      }
      continue
    }
    if (span.start < previous.end) {
      throw new Error(`Overlapping hash import replacements at ${previous.start}-${previous.end} and ${span.start}-${span.end}`)
    }
    unique.push(span)
  }
  return unique
}

export function rewriteHashImportsInSource(
  source: string,
  imports: HashImportMap,
  checkoutRoot: string,
  fromFile: string
): string {
  const spans = collectRuntimeHashLiteralSpans(fromFile, source)
  if (spans.length === 0) {
    return source
  }
  let next = source
  for (const span of [...spans].sort((left, right) => right.start - left.start)) {
    const resolved = resolveHashImportTarget(span.specifier, imports, checkoutRoot, fromFile)
    next = `${next.slice(0, span.start)}${JSON.stringify(resolved)}${next.slice(span.end)}`
  }
  return next
}

export function parseRewrittenModuleSpecifiers(filename: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filename)
  )
  if (parseDiagnosticsOf(sourceFile).length > 0) {
    throw new Error(`Rewritten source failed to parse: ${filename}`)
  }
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return specifiers
}

