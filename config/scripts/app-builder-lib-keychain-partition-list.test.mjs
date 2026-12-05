import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  patchMacCodeSignSource,
  resolveMacCodeSignPath
} from './app-builder-lib-keychain-partition-list.mjs'

const partitionBuggy =
  '["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychainFile]'
const buggy = [
  'return await importCerts(keychainFile, certPaths, cscPasswords);',
  'async function importCerts(keychainFile, paths, keyPasswords) {',
  'await exec(["import", "-P", password]);',
  partitionBuggy
].join('\n')

describe('app-builder-lib keychain partition-list patch', () => {
  it('keeps the p12 password on import and uses the keychain password for -k', () => {
    const result = patchMacCodeSignSource(buggy)
    expect(result.alreadyPatched).toBe(false)
    expect(result.source).toContain('"-P", password')
    expect(result.source).toContain('"-k", keychainPassword, keychainFile')
    expect(result.source).not.toContain(partitionBuggy)
    expect(result.source).toContain('cscPasswords, keychainPassword)')
    expect(patchMacCodeSignSource(result.source).alreadyPatched).toBe(true)
  })

  it('resolves and patches the dependency used by the installed electron-builder', () => {
    const file = resolveMacCodeSignPath()
    const source = readFileSync(file, 'utf8')
    const result = patchMacCodeSignSource(source)
    expect(result.source).toContain('"-k", keychainPassword, keychainFile')
    expect(result.source).toContain('"-P", password')
  })

  it('refuses an unknown macCodeSign.js shape', () => {
    expect(() => patchMacCodeSignSource('export function sign() {}')).toThrow(/26\.15\.3/)
  })
})
