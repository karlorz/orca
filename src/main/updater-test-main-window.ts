import type { BrowserWindow } from 'electron'

export function updaterMainWindow(
  send: (channel: string, ...args: unknown[]) => void
): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updater delivery checks both lifetimes, then calls only webContents.send.
  return {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send }
  } as unknown as BrowserWindow
}
