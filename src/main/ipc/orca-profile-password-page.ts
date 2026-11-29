import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { BrowserWindow, ipcMain } from 'electron'
import type { OpenDesktopPasswordPageResult } from '../../shared/orca-profiles/orca-profiles'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { openDesktopPasswordPage } from '../runtime/mobile-cloud-relay/desktop-password-handoff'

export function registerOrcaProfilePasswordPageHandler(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'orcaProfiles:openPasswordPage',
    async (event): Promise<OpenDesktopPasswordPageResult> => {
      const win = BrowserWindow.fromWebContents(event.sender)
      return openDesktopPasswordPage({
        userDataPath: getProfileUserDataPath(),
        getWindow: () => win
      })
    }
  )
}
