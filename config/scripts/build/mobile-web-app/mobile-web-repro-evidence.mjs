import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { mobileWebBundleBrotliPath } from './mobile-web-bundle-manifest.mjs'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))

export const MOBILE_WEB_REPRO_EVIDENCE_ENV = 'MOBILE_WEB_REPRO_EVIDENCE_DIR'
export const MOBILE_WEB_REPRO_CORRELATION_ENV = 'MOBILE_WEB_REPRO_CORRELATION'

export const EVIDENCE_BOUNDS = {
  snippetRadius: 64,
  maxSamePathDiffs: 8,
  maxDeclaredIdentityDiffs: 8,
  maxUnmatchedRawCopies: 8,
  maxRawBytesPerFile: 64 * 1024,
  maxRawBytesTotal: 512 * 1024
}

export const ENTRY_MODULE_SRC =
  /<script type="module" src="\/(assets\/[0-9a-f]{16}\.js)"><\/script>/

export function resolveReproEvidenceDir(env = process.env, root = projectDir) {
  const fromEnv = env[MOBILE_WEB_REPRO_EVIDENCE_ENV]
  if (typeof fromEnv === 'string' && fromEnv.length > 0) {
    return fromEnv
  }
  return join(root, 'out', 'mobile-web-repro-evidence')
}

export function assetFingerprint(asset) {
  return {
    path: asset.path,
    sha256: asset.sha256,
    byteLength: asset.byteLength,
    contentType: asset.contentType,
    ...(asset.brotliByteLength === undefined ? {} : { brotliByteLength: asset.brotliByteLength })
  }
}

export function fingerprintsEqual(left, right) {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.path === right.path &&
    left.sha256 === right.sha256 &&
    left.byteLength === right.byteLength &&
    left.contentType === right.contentType
  )
}

export function listAssetFingerprints(manifest) {
  return [...manifest.assets]
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
    .map(assetFingerprint)
}

export function entryScriptPathFromHtml(html) {
  return ENTRY_MODULE_SRC.exec(html)?.[1] ?? null
}

export function safeArtifactName(assetPath) {
  if (
    typeof assetPath !== 'string' ||
    assetPath.length === 0 ||
    assetPath.includes('..') ||
    assetPath.startsWith('/') ||
    assetPath.includes('\\')
  ) {
    throw new Error(`unsafe asset path ${String(assetPath)}`)
  }
  return assetPath.replaceAll('/', '__')
}

export function compareAssetManifests(initial, first, second) {
  const byPath = (manifest) =>
    new Map(listAssetFingerprints(manifest).map((asset) => [asset.path, asset]))
  const initialMap = byPath(initial)
  const firstMap = byPath(first)
  const secondMap = byPath(second)
  const paths = [...new Set([...initialMap.keys(), ...firstMap.keys(), ...secondMap.keys()])].sort()
  const assets = paths.map((path) => ({
    path,
    initial: initialMap.get(path) ?? null,
    first: firstMap.get(path) ?? null,
    second: secondMap.get(path) ?? null
  }))
  const samePathChanged = assets.filter((row) => {
    const present = [row.initial, row.first, row.second].filter(Boolean)
    return present.length > 1 && present.slice(1).some((asset) => !fingerprintsEqual(present[0], asset))
  })
  const unmatched = {
    initialNotFirst: assets.filter((row) => row.initial && !row.first),
    firstNotInitial: assets.filter((row) => row.first && !row.initial),
    firstNotSecond: assets.filter((row) => row.first && !row.second),
    secondNotFirst: assets.filter((row) => row.second && !row.first)
  }
  return {
    initialBuildId: initial.buildId,
    firstBuildId: first.buildId,
    secondBuildId: second.buildId,
    initialTotalBytes: initial.totalBytes,
    firstTotalBytes: first.totalBytes,
    secondTotalBytes: second.totalBytes,
    assetCount: {
      initial: initial.assets.length,
      first: first.assets.length,
      second: second.assets.length
    },
    catalogs: {
      initial: initial.catalogs ?? [],
      first: first.catalogs ?? [],
      second: second.catalogs ?? []
    },
    assets,
    samePathChanged,
    unmatched
  }
}

export function compareCatalogsByLocale(initial, first, second) {
  const locales = [
    ...new Set(
      [initial, first, second].flatMap((manifest) =>
        (manifest.catalogs ?? []).map((catalog) => catalog.locale)
      )
    )
  ].sort()
  return locales
    .map((locale) => {
      const pick = (manifest) =>
        (manifest.catalogs ?? []).find((catalog) => catalog.locale === locale) ?? null
      return {
        identity: 'catalog-locale',
        locale,
        initial: pick(initial),
        first: pick(first),
        second: pick(second)
      }
    })
    .filter(
      (row) =>
        !fingerprintsEqual(row.initial, row.first) || !fingerprintsEqual(row.first, row.second)
    )
}

export function firstDifferingByte(left, right) {
  const limit = Math.min(left.byteLength, right.byteLength)
  for (let offset = 0; offset < limit; offset++) {
    if (left[offset] !== right[offset]) {
      return { offset, left: left[offset], right: right[offset] }
    }
  }
  if (left.byteLength === right.byteLength) {
    return null
  }
  return {
    offset: limit,
    left: limit < left.byteLength ? left[limit] : null,
    right: limit < right.byteLength ? right[limit] : null
  }
}

export function boundedHexSnippet(bytes, offset, radius = EVIDENCE_BOUNDS.snippetRadius) {
  const start = Math.max(0, offset - radius)
  const end = Math.min(bytes.byteLength, offset + radius)
  const window = Buffer.from(bytes.subarray(start, end))
  return {
    start,
    end,
    hex: window.toString('hex'),
    latin1: window.toString('latin1')
  }
}

export async function readAssetBytes(bundleDir, assetPath) {
  try {
    const copy = await readFile(join(bundleDir, mobileWebBundleBrotliPath(assetPath)))
    return brotliDecompressSync(copy)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
  return readFile(join(bundleDir, assetPath))
}

export function diffByteSides(from, to, left, right) {
  if (!left && !right) {
    return null
  }
  if (left && right) {
    const diff = firstDifferingByte(left, right)
    if (!diff) {
      return null
    }
    return {
      from,
      to,
      presence: 'both',
      offset: diff.offset,
      leftByte: diff.left,
      rightByte: diff.right,
      leftLength: left.byteLength,
      rightLength: right.byteLength,
      deltaBytes: right.byteLength - left.byteLength,
      leftSnippet: boundedHexSnippet(left, diff.offset),
      rightSnippet: boundedHexSnippet(right, diff.offset)
    }
  }
  const present = left ?? right
  return {
    from,
    to,
    presence: left ? 'removed' : 'added',
    offset: 0,
    leftByte: left ? left[0] : null,
    rightByte: right ? right[0] : null,
    leftLength: left ? left.byteLength : 0,
    rightLength: right ? right.byteLength : 0,
    deltaBytes: (right ? right.byteLength : 0) - (left ? left.byteLength : 0),
    leftSnippet: left ? boundedHexSnippet(left, 0) : null,
    rightSnippet: right ? boundedHexSnippet(right, 0) : null,
    presentBytes: present.byteLength
  }
}

async function byteDiffsForFingerprints(initialFp, firstFp, secondFp, dirs) {
  const readSide = async (fingerprint, dir) =>
    fingerprint ? readAssetBytes(dir, fingerprint.path) : null
  const initialBytes = await readSide(initialFp, dirs.initialDir)
  const firstBytes = await readSide(firstFp, dirs.firstDir)
  const secondBytes = await readSide(secondFp, dirs.secondDir)
  return [
    diffByteSides('initial', 'first', initialBytes, firstBytes),
    diffByteSides('initial', 'second', initialBytes, secondBytes),
    diffByteSides('first', 'second', firstBytes, secondBytes)
  ].filter(Boolean)
}

function fingerprintLabel(asset) {
  if (!asset) {
    return 'missing'
  }
  return `${String(asset.byteLength)}/${asset.sha256.slice(0, 8)}`
}

function writeJson(path, value) {
  return writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function readEntryScriptPath(bundleDir) {
  try {
    const html = await readFile(join(bundleDir, 'index.html'), 'utf8')
    return entryScriptPathFromHtml(html)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function copyUnmatchedRaw(evidenceDir, unmatched, dirs) {
  const queue = [
    ...unmatched.initialNotFirst.map((row) => ({
      side: 'initial',
      dir: dirs.initialDir,
      asset: row.initial
    })),
    ...unmatched.firstNotInitial.map((row) => ({
      side: 'first',
      dir: dirs.firstDir,
      asset: row.first
    })),
    ...unmatched.secondNotFirst.map((row) => ({
      side: 'second',
      dir: dirs.secondDir,
      asset: row.second
    }))
  ]
  const copies = []
  let total = 0
  for (const item of queue) {
    if (copies.length >= EVIDENCE_BOUNDS.maxUnmatchedRawCopies) {
      break
    }
    if (total >= EVIDENCE_BOUNDS.maxRawBytesTotal) {
      break
    }
    const bytes = await readAssetBytes(item.dir, item.asset.path)
    const remaining = EVIDENCE_BOUNDS.maxRawBytesTotal - total
    const cap = Math.min(EVIDENCE_BOUNDS.maxRawBytesPerFile, remaining, bytes.byteLength)
    const destDir = join(evidenceDir, 'unmatched-raw', item.side)
    await mkdir(destDir, { recursive: true })
    await writeFile(join(destDir, safeArtifactName(item.asset.path)), bytes.subarray(0, cap))
    copies.push({
      side: item.side,
      path: item.asset.path,
      bytesWritten: cap,
      sourceBytes: bytes.byteLength,
      truncated: cap < bytes.byteLength
    })
    total += cap
  }
  return {
    bounds: EVIDENCE_BOUNDS,
    copies,
    totalBytesWritten: total,
    queued: queue.length,
    omitted: queue.length - copies.length
  }
}

export async function writeMobileWebReproEvidence({
  evidenceDir,
  initialManifest,
  firstManifest,
  secondManifest,
  initialDir,
  firstDir,
  secondDir,
  correlation = process.env[MOBILE_WEB_REPRO_CORRELATION_ENV] ?? ''
}) {
  await mkdir(evidenceDir, { recursive: true })
  const dirs = { initialDir, firstDir, secondDir }
  const comparison = compareAssetManifests(initialManifest, firstManifest, secondManifest)
  const samePath = []
  for (const [index, row] of comparison.samePathChanged.entries()) {
    samePath.push({
      identity: 'path',
      path: row.path,
      initial: row.initial,
      first: row.first,
      second: row.second,
      byteDiffs:
        index < EVIDENCE_BOUNDS.maxSamePathDiffs
          ? await byteDiffsForFingerprints(row.initial, row.first, row.second, dirs)
          : []
    })
  }
  const unmatchedDiffs = []
  const unmatchedRows = [
    ...comparison.unmatched.initialNotFirst,
    ...comparison.unmatched.firstNotInitial,
    ...comparison.unmatched.secondNotFirst.filter(
      (row) => !comparison.unmatched.firstNotInitial.some((added) => added.path === row.path)
    )
  ]
  for (const [index, row] of unmatchedRows.entries()) {
    unmatchedDiffs.push({
      path: row.path,
      initial: row.initial,
      first: row.first,
      second: row.second,
      byteDiffs:
        index < EVIDENCE_BOUNDS.maxUnmatchedRawCopies
          ? await byteDiffsForFingerprints(row.initial, row.first, row.second, dirs)
          : []
    })
  }
  const entryPaths = {
    initial: await readEntryScriptPath(initialDir),
    first: await readEntryScriptPath(firstDir),
    second: await readEntryScriptPath(secondDir)
  }
  const entryFingerprints = {
    initial: entryPaths.initial
      ? (comparison.assets.find((row) => row.path === entryPaths.initial)?.initial ?? null)
      : null,
    first: entryPaths.first
      ? (comparison.assets.find((row) => row.path === entryPaths.first)?.first ?? null)
      : null,
    second: entryPaths.second
      ? (comparison.assets.find((row) => row.path === entryPaths.second)?.second ?? null)
      : null
  }
  const entryPathsDiffer =
    entryPaths.initial !== entryPaths.first || entryPaths.first !== entryPaths.second
  const entryIdentity =
    entryPathsDiffer && (entryFingerprints.initial || entryFingerprints.first)
      ? {
          identity: 'entrypoint-script',
          paths: entryPaths,
          initial: entryFingerprints.initial,
          first: entryFingerprints.first,
          second: entryFingerprints.second,
          byteDiffs: await byteDiffsForFingerprints(
            entryFingerprints.initial,
            entryFingerprints.first,
            entryFingerprints.second,
            dirs
          )
        }
      : null
  const catalogIdentities = []
  for (const [index, row] of compareCatalogsByLocale(
    initialManifest,
    firstManifest,
    secondManifest
  ).entries()) {
    catalogIdentities.push({
      ...row,
      byteDiffs:
        index < EVIDENCE_BOUNDS.maxDeclaredIdentityDiffs
          ? await byteDiffsForFingerprints(row.initial, row.first, row.second, dirs)
          : []
    })
  }
  const rawCopies = await copyUnmatchedRaw(evidenceDir, comparison.unmatched, dirs)
  await writeJson(join(evidenceDir, 'initial-manifest.json'), initialManifest)
  await writeJson(join(evidenceDir, 'first-manifest.json'), firstManifest)
  await writeJson(join(evidenceDir, 'second-manifest.json'), secondManifest)
  await writeJson(join(evidenceDir, 'asset-index.json'), {
    correlation,
    bounds: EVIDENCE_BOUNDS,
    initialBuildId: comparison.initialBuildId,
    firstBuildId: comparison.firstBuildId,
    secondBuildId: comparison.secondBuildId,
    initialTotalBytes: comparison.initialTotalBytes,
    firstTotalBytes: comparison.firstTotalBytes,
    secondTotalBytes: comparison.secondTotalBytes,
    assetCount: comparison.assetCount,
    catalogs: comparison.catalogs,
    assets: comparison.assets
  })
  await writeJson(join(evidenceDir, 'same-path-changed.json'), {
    bounds: EVIDENCE_BOUNDS,
    changedCount: samePath.length,
    changed: samePath
  })
  await writeJson(join(evidenceDir, 'unmatched-assets.json'), {
    bounds: EVIDENCE_BOUNDS,
    initialNotFirst: comparison.unmatched.initialNotFirst,
    firstNotInitial: comparison.unmatched.firstNotInitial,
    firstNotSecond: comparison.unmatched.firstNotSecond,
    secondNotFirst: comparison.unmatched.secondNotFirst,
    diffs: unmatchedDiffs
  })
  await writeJson(join(evidenceDir, 'declared-identities.json'), {
    bounds: EVIDENCE_BOUNDS,
    entryScript: entryIdentity,
    catalogs: catalogIdentities
  })
  await writeJson(join(evidenceDir, 'raw-copy-manifest.json'), rawCopies)
  if (correlation) {
    await writeFile(join(evidenceDir, 'correlation.txt'), `${correlation}\n`)
  }
  const unmatchedCount =
    comparison.unmatched.initialNotFirst.length + comparison.unmatched.firstNotInitial.length
  const summary = [
    correlation ? `correlation ${correlation}` : 'correlation none',
    `initial buildId ${comparison.initialBuildId} ${String(comparison.initialTotalBytes)} bytes`,
    `first buildId ${comparison.firstBuildId} ${String(comparison.firstTotalBytes)} bytes`,
    `second buildId ${comparison.secondBuildId} ${String(comparison.secondTotalBytes)} bytes`,
    `same-path changed: ${String(samePath.length)}`,
    `unmatched initialNotFirst: ${String(comparison.unmatched.initialNotFirst.length)}`,
    `unmatched firstNotInitial: ${String(comparison.unmatched.firstNotInitial.length)}`,
    `declared entry-script identity: ${entryIdentity ? 'yes' : 'no'}`,
    `declared catalog-locale identities: ${String(catalogIdentities.length)}`,
    `raw copies: ${String(rawCopies.copies.length)} files`,
    `raw copy bytes: ${String(rawCopies.totalBytesWritten)}`,
    `raw copy per-file cap: ${String(EVIDENCE_BOUNDS.maxRawBytesPerFile)}`,
    `raw copy total cap: ${String(EVIDENCE_BOUNDS.maxRawBytesTotal)}`,
    ...samePath.map((row) => {
      const initial = fingerprintLabel(row.initial)
      const first = fingerprintLabel(row.first)
      const second = fingerprintLabel(row.second)
      return `  path ${row.path} initial=${initial} first=${first} second=${second}`
    }),
    ...comparison.unmatched.initialNotFirst.map(
      (row) => `  removed ${row.path} ${fingerprintLabel(row.initial)}`
    ),
    ...comparison.unmatched.firstNotInitial.map(
      (row) => `  added ${row.path} ${fingerprintLabel(row.first)}`
    )
  ].join('\n')
  await writeFile(join(evidenceDir, 'summary.txt'), `${summary}\n`)
  return { ...comparison, unmatchedCount, entryIdentity, catalogIdentities, rawCopies }
}
