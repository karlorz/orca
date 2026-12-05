import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CALL_FROM = 'return await importCerts(keychainFile, certPaths, cscPasswords);'
const CALL_TO =
  'return await importCerts(keychainFile, certPaths, cscPasswords, keychainPassword);'
const SIG_FROM = 'async function importCerts(keychainFile, paths, keyPasswords) {'
const SIG_TO = 'async function importCerts(keychainFile, paths, keyPasswords, keychainPassword) {'
const PARTITION_FROM =
  '["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychainFile]'
const PARTITION_TO =
  '["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", ' +
  'keychainPassword, keychainFile]'

export function patchMacCodeSignSource(source) {
  if (source.includes(CALL_TO) && source.includes(PARTITION_TO) && source.includes(SIG_TO)) {
    return { source, alreadyPatched: true }
  }
  const missing =
    !source.includes(CALL_FROM) || !source.includes(SIG_FROM) || !source.includes(PARTITION_FROM)
  if (missing) {
    throw new Error(
      'app-builder-lib macCodeSign.js does not match the 26.15.3 partition-list password bug'
    )
  }
  const patched = [CALL_FROM, SIG_FROM, PARTITION_FROM].reduce(
    (next, from, index) => next.replace(from, [CALL_TO, SIG_TO, PARTITION_TO][index]),
    source
  )
  return { source: patched, alreadyPatched: false }
}

export function resolveMacCodeSignPath(cwd = process.cwd()) {
  const require = createRequire(join(cwd, 'package.json'))
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
  const pkg = builderRequire.resolve('app-builder-lib/package.json')
  return join(dirname(pkg), 'out/codeSign/macCodeSign.js')
}

function main() {
  const file = resolveMacCodeSignPath()
  const metadata = JSON.parse(readFileSync(join(dirname(file), '../../package.json'), 'utf8'))
  if (metadata.version !== '26.15.3') {
    throw new Error(`Unsupported app-builder-lib version: ${metadata.version}`)
  }
  const current = readFileSync(file, 'utf8')
  const result = patchMacCodeSignSource(current)
  if (result.alreadyPatched) {
    console.log(`app-builder-lib partition-list already uses keychainPassword: ${file}`)
    return
  }
  writeFileSync(file, result.source)
  console.log(`app-builder-lib partition-list now uses keychainPassword: ${file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
