import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  contentTypeForExtension,
  hashedAsset,
  readDesktopVersion,
  readProtocolWindow,
  sha256Hex,
  writeMobileWebBundleTree
} from './mobile-web-bundle-manifest.mjs'
import {
  EVIDENCE_BOUNDS,
  firstDifferingByte,
  resolveReproEvidenceDir,
  safeArtifactName,
  writeMobileWebReproEvidence
} from './mobile-web-repro-evidence.mjs'

const dirs = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

async function versions() {
  const [desktopVersion, protocolWindow] = await Promise.all([
    readDesktopVersion(),
    readProtocolWindow()
  ])
  return { desktopVersion, protocolWindow }
}

function htmlAsset(html) {
  const indexBytes = Buffer.from(html, 'utf8')
  return {
    bytes: indexBytes,
    path: 'index.html',
    sha256: sha256Hex(indexBytes),
    byteLength: indexBytes.byteLength,
    contentType: contentTypeForExtension('html')
  }
}

async function tree(outDir, { html, scriptSource, catalogBody }) {
  const { desktopVersion, protocolWindow } = await versions()
  const written = [htmlAsset(html)]
  if (scriptSource !== undefined) {
    written.push(hashedAsset(Buffer.from(scriptSource, 'utf8'), 'js'))
  }
  const catalogs = []
  if (catalogBody !== undefined) {
    const bytes = Buffer.from(catalogBody, 'utf8')
    const sha256 = sha256Hex(bytes)
    catalogs.push({
      locale: 'es',
      bytes,
      path: `catalogs/${sha256}.json`,
      sha256,
      byteLength: bytes.byteLength
    })
  }
  return writeMobileWebBundleTree({
    outDir,
    written,
    catalogs,
    desktopVersion,
    protocolWindow
  })
}

async function evidenceFor(initial, first, second) {
  const evidenceDir = join(scratch('orca-mobile-web-repro-'), 'evidence')
  const comparison = await writeMobileWebReproEvidence({
    evidenceDir,
    initialManifest: initial.manifest,
    firstManifest: first.manifest,
    secondManifest: second.manifest,
    initialDir: initial.outDir,
    firstDir: first.outDir,
    secondDir: second.outDir,
    correlation: 'item35-test-corr'
  })
  return { evidenceDir, comparison }
}

describe('mobile-web repro evidence', () => {
  it('uses the diagnostic env dir when set', () => {
    expect(resolveReproEvidenceDir({ MOBILE_WEB_REPRO_EVIDENCE_DIR: '/tmp/repro' }, '/repo')).toBe(
      '/tmp/repro'
    )
    expect(resolveReproEvidenceDir({}, '/repo')).toBe(
      join('/repo', 'out', 'mobile-web-repro-evidence')
    )
  })

  it('indexes hashed path add/remove without inventing a same-path pair', async () => {
    const root = scratch('orca-mobile-web-repro-')
    const html = '<!doctype html>\n'
    const initial = await tree(join(root, 'initial'), { html, scriptSource: 'AAAA' })
    const first = await tree(join(root, 'first'), { html, scriptSource: 'AAAAAAAA' })
    const second = await tree(join(root, 'second'), { html, scriptSource: 'AAAAAAAA' })
    const { evidenceDir, comparison } = await evidenceFor(initial, first, second)
    expect(comparison.firstBuildId).toBe(comparison.secondBuildId)
    expect(comparison.initialBuildId).not.toBe(comparison.firstBuildId)
    expect(comparison.firstTotalBytes - comparison.initialTotalBytes).toBe(4)
    expect(comparison.samePathChanged).toEqual([])
    expect(comparison.unmatched.initialNotFirst).toHaveLength(1)
    expect(comparison.unmatched.firstNotInitial).toHaveLength(1)
    expect(comparison.unmatched.initialNotFirst[0].path).not.toBe(
      comparison.unmatched.firstNotInitial[0].path
    )
    expect(comparison.entryIdentity).toBeNull()
    const unmatched = JSON.parse(readFileSync(join(evidenceDir, 'unmatched-assets.json'), 'utf8'))
    const removedDiff = unmatched.diffs.find((row) => row.initial && !row.first)
    const addedDiff = unmatched.diffs.find((row) => row.first && !row.initial)
    expect(removedDiff.byteDiffs.some((diff) => diff.presence === 'removed')).toBe(true)
    expect(addedDiff.byteDiffs.some((diff) => diff.presence === 'added')).toBe(true)
    expect(removedDiff.byteDiffs[0].leftLength).toBe(4)
    expect(addedDiff.byteDiffs[0].rightLength).toBe(8)
    const removedName = safeArtifactName(comparison.unmatched.initialNotFirst[0].path)
    const addedName = safeArtifactName(comparison.unmatched.firstNotInitial[0].path)
    expect(existsSync(join(evidenceDir, 'unmatched-raw', 'initial', removedName))).toBe(true)
    expect(existsSync(join(evidenceDir, 'unmatched-raw', 'first', addedName))).toBe(true)
    const copies = JSON.parse(readFileSync(join(evidenceDir, 'raw-copy-manifest.json'), 'utf8'))
    expect(copies.bounds.maxRawBytesPerFile).toBe(EVIDENCE_BOUNDS.maxRawBytesPerFile)
    expect(copies.bounds.maxRawBytesTotal).toBe(EVIDENCE_BOUNDS.maxRawBytesTotal)
    expect(firstDifferingByte(Buffer.from('AAAA'), Buffer.from('AAAAAAAA'))).toEqual({
      offset: 4,
      left: null,
      right: 65
    })
  })

  it('emits a same-path byte diff when index.html grows by 4 bytes', async () => {
    const root = scratch('orca-mobile-web-repro-')
    const initial = await tree(join(root, 'initial'), { html: '<!doctype html>\nAAAA' })
    const first = await tree(join(root, 'first'), { html: '<!doctype html>\nAAAAAAAA' })
    const second = await tree(join(root, 'second'), { html: '<!doctype html>\nAAAAAAAA' })
    const { evidenceDir, comparison } = await evidenceFor(initial, first, second)
    expect(comparison.samePathChanged).toHaveLength(1)
    expect(comparison.samePathChanged[0].path).toBe('index.html')
    expect(comparison.unmatched.initialNotFirst).toEqual([])
    expect(comparison.unmatched.firstNotInitial).toEqual([])
    const samePath = JSON.parse(readFileSync(join(evidenceDir, 'same-path-changed.json'), 'utf8'))
    const htmlDiff = samePath.changed[0].byteDiffs.find(
      (diff) => diff.from === 'initial' && diff.to === 'first'
    )
    expect(htmlDiff.presence).toBe('both')
    expect(htmlDiff.deltaBytes).toBe(4)
    expect(htmlDiff.offset).toBe(20)
  })

  it('pairs entry scripts named by index.html across content-hashed paths', async () => {
    const root = scratch('orca-mobile-web-repro-')
    const script = (source) => hashedAsset(Buffer.from(source, 'utf8'), 'js')
    const named = async (outDir, source) => {
      const asset = script(source)
      const html = `<!doctype html>\n<script type="module" src="/${asset.path}"></script>\n`
      const { desktopVersion, protocolWindow } = await versions()
      return writeMobileWebBundleTree({
        outDir,
        written: [htmlAsset(html), asset],
        desktopVersion,
        protocolWindow
      })
    }
    const initial = await named(join(root, 'initial'), 'AAAA')
    const first = await named(join(root, 'first'), 'AAAAAAAA')
    const second = await named(join(root, 'second'), 'AAAAAAAA')
    const { evidenceDir, comparison } = await evidenceFor(initial, first, second)
    expect(comparison.unmatched.initialNotFirst).toHaveLength(1)
    expect(comparison.unmatched.firstNotInitial).toHaveLength(1)
    expect(comparison.entryIdentity.identity).toBe('entrypoint-script')
    const entryDiff = comparison.entryIdentity.byteDiffs.find(
      (diff) => diff.from === 'initial' && diff.to === 'first'
    )
    expect(entryDiff.presence).toBe('both')
    expect(entryDiff.deltaBytes).toBe(4)
    const declared = JSON.parse(readFileSync(join(evidenceDir, 'declared-identities.json'), 'utf8'))
    expect(declared.entryScript.identity).toBe('entrypoint-script')
  })

  it('pairs host catalogs by locale when content-hashed paths change', async () => {
    const root = scratch('orca-mobile-web-repro-')
    const html = '<!doctype html>\n'
    const initial = await tree(join(root, 'initial'), { html, catalogBody: 'AAAA' })
    const first = await tree(join(root, 'first'), { html, catalogBody: 'AAAAAAAA' })
    const second = await tree(join(root, 'second'), { html, catalogBody: 'AAAAAAAA' })
    const { comparison } = await evidenceFor(initial, first, second)
    expect(comparison.catalogIdentities).toHaveLength(1)
    expect(comparison.catalogIdentities[0].identity).toBe('catalog-locale')
    expect(comparison.catalogIdentities[0].locale).toBe('es')
    expect(comparison.catalogIdentities[0].initial.path).not.toBe(
      comparison.catalogIdentities[0].first.path
    )
    const catalogDiff = comparison.catalogIdentities[0].byteDiffs.find(
      (diff) => diff.from === 'initial' && diff.to === 'first'
    )
    expect(catalogDiff.presence).toBe('both')
    expect(catalogDiff.deltaBytes).toBe(4)
  })
})
