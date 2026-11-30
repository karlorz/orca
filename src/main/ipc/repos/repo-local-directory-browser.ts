import { RuntimeServerEnvironmentCommands } from '../../runtime/files/server-browse/runtime-server-environment-commands'

const localDirectoryBrowser = new RuntimeServerEnvironmentCommands()

export function browseLocalDirectory(dirPath: string) {
  return localDirectoryBrowser.browseDirectory(dirPath)
}
