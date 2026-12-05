import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  patchMacCodeSignSource,
  resolveMacCodeSignPath
} from './app-builder-lib-keychain-partition-list.mjs'

const callFrom = 'return await importCerts(keychainFile, certPaths, cscPasswords);'
const callTo = 'return await importCerts(keychainFile, certPaths, cscPasswords, keychainPassword);'
const sigFrom = 'async function importCerts(keychainFile, paths, keyPasswords) {'
const sigTo = 'async function importCerts(keychainFile, paths, keyPasswords, keychainPassword) {'
const partitionBuggy =
  '["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychainFile]'
const partitionFixed =
  '["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", keychainPassword, keychainFile]'
const buggy = [callFrom, sigFrom, 'await exec(["import", "-P", password]);', partitionBuggy].join(
  '\n'
)

describe('app-builder-lib keychain partition-list patch', () => {
  it('keeps the p12 password on import and uses the keychain password for -k', () => {
    const result = patchMacCodeSignSource(buggy)
    expect(result.alreadyPatched).toBe(false)
    expect(result.source).toContain('"-P", password')
    expect(result.source).toContain(partitionFixed)
    expect(result.source).toContain(callTo)
    expect(result.source).toContain(sigTo)
    expect(result.source).not.toContain(partitionBuggy)
    expect(result.source).not.toContain(callFrom)
    expect(result.source).not.toContain(sigFrom)
    expect(patchMacCodeSignSource(result.source).alreadyPatched).toBe(true)
  })

  it('resolves and patches the dependency used by the installed electron-builder', () => {
    const file = resolveMacCodeSignPath()
    const metadata = JSON.parse(readFileSync(join(dirname(file), '../../package.json'), 'utf8'))
    expect(metadata.version).toBe('26.15.3')
    const source = readFileSync(file, 'utf8')
    expect(source.split(callFrom).length - 1).toBe(1)
    expect(source.split(sigFrom).length - 1).toBe(1)
    expect(source.split(partitionBuggy).length - 1).toBe(1)
    expect(source).not.toContain(callTo)
    expect(source).not.toContain(sigTo)
    expect(source).not.toContain(partitionFixed)
    expect(source).toContain('"-P", password')
    const result = patchMacCodeSignSource(source)
    expect(result.alreadyPatched).toBe(false)
    expect(result.source).toContain(partitionFixed)
    expect(result.source).toContain('"-P", password')
    expect(result.source).not.toContain(partitionBuggy)
    expect(patchMacCodeSignSource(result.source).alreadyPatched).toBe(true)
  })

  it('refuses an unknown macCodeSign.js shape', () => {
    expect(() => patchMacCodeSignSource('export function sign() {}')).toThrow(/26\.15\.3/)
  })

  it('refuses duplicate unpatched or patched snippets', () => {
    expect(() => patchMacCodeSignSource(`${buggy}\n${partitionBuggy}`)).toThrow(/26\.15\.3/)
    const patched = patchMacCodeSignSource(buggy).source
    expect(() => patchMacCodeSignSource(`${patched}\n${partitionFixed}`)).toThrow(/26\.15\.3/)
  })

  it('refuses a partial patch state', () => {
    expect(() => patchMacCodeSignSource([callFrom, sigFrom].join('\n'))).toThrow(/26\.15\.3/)
  })

  it('refuses a mixed patched and unpatched state', () => {
    expect(() => patchMacCodeSignSource([callTo, sigFrom, partitionBuggy].join('\n'))).toThrow(
      /26\.15\.3/
    )
  })
})
