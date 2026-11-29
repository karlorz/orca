import { readFile } from 'node:fs/promises'
import { normalizeProfileIndex, type ActiveOrcaProfileState } from './profile-index-store'
import {
  getOrcaProfileIndexPath,
  getOrcaProfileDirectory,
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from './profile-storage-paths'

/** Authentication reads an initialized profile; it must never create or migrate one. */
export async function readActiveOrcaProfile(
  userDataPath: string
): Promise<ActiveOrcaProfileState | null> {
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  for (const path of [indexPath, `${indexPath}.bak`]) {
    try {
      const index = normalizeProfileIndex(JSON.parse(await readFile(path, 'utf8')))
      const profile = index?.profiles.find((row) => row.id === index.activeProfileId)
      if (index && profile) {
        return {
          index,
          profile,
          dataFile: getOrcaProfileDataFile(profile.id, userDataPath),
          stateDatabaseFile: getOrcaProfileStateDatabaseFile(profile.id, userDataPath),
          profileDirectory: getOrcaProfileDirectory(profile.id, userDataPath)
        }
      }
    } catch {
      // A valid backup can recover an unreadable primary; otherwise authentication fails closed.
    }
  }
  return null
}
