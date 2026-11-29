import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readActiveOrcaProfile } from './active-profile-reader'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileIndexPath } from './profile-storage-paths'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})
async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'orca-active-profile-'))
  directories.push(path)
  return path
}
function index() {
  const profile = createDefaultLocalOrcaProfile(1)
  return { schemaVersion: 1, activeProfileId: profile.id, profiles: [profile] }
}
describe('authentication active-profile reader', () => {
  it('fails closed without initializing an absent profile index', async () => {
    const path = await directory()
    expect(await readActiveOrcaProfile(path)).toBeNull()
    await expect(readFile(getOrcaProfileIndexPath(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('recovers a valid backup without replacing the corrupt primary', async () => {
    const path = await directory()
    const primary = getOrcaProfileIndexPath(path)
    await writeFile(primary, '{broken')
    await writeFile(`${primary}.bak`, JSON.stringify(index()))
    expect(await readActiveOrcaProfile(path)).toMatchObject({ profile: index().profiles[0] })
    expect(await readFile(primary, 'utf8')).toBe('{broken')
  })
  it('refuses profile identifiers that would escape their directory', async () => {
    const path = await directory()
    const invalid = index()
    invalid.profiles[0]!.id = '../outside'
    invalid.activeProfileId = '../outside'
    await writeFile(getOrcaProfileIndexPath(path), JSON.stringify(invalid))
    expect(await readActiveOrcaProfile(path)).toBeNull()
  })
})
