import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import { isSameEditorOwner } from '../../../store/slices/editor/file-ids/editor-file-ids'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import { sameOpenFiles } from './state-equality-files'

export function isReplacedWebSessionOpenFile(
  file: OpenFile,
  input: {
    worktreeId: string
    environmentId: string | null | undefined
    mirroredFileRecords: ReadonlySet<OpenFile>
    removedEditorFileIds: ReadonlySet<string>
    mirroredEditorFileIds: ReadonlySet<string>
  }
): boolean {
  return (
    input.mirroredFileRecords.has(file) ||
    (isSameEditorOwner(file, input.worktreeId, input.environmentId) &&
      (input.removedEditorFileIds.has(file.id) || input.mirroredEditorFileIds.has(file.id)))
  )
}

export function nextWebSessionOpenFilesAfterBrowserMirror(input: {
  openFiles: OpenFile[]
  worktreeId: string
  replacedOpenFileCount: number
  mirroredOpenFiles: OpenFile[]
  isReplacedOpenFile: (file: OpenFile) => boolean
}): OpenFile[] {
  if (input.replacedOpenFileCount === 0 && input.mirroredOpenFiles.length === 0) {
    return input.openFiles
  }
  const retained = input.openFiles.filter(
    (file) =>
      !(worktreeIdsEqual(file.worktreeId, input.worktreeId) && input.isReplacedOpenFile(file))
  )
  const next = [...retained, ...input.mirroredOpenFiles]
  return sameOpenFiles(input.openFiles, next) ? input.openFiles : next
}

export function removedWebSessionEditorFileIds(input: {
  files: readonly OpenFile[]
  worktreeId: string
  environmentId: string | null | undefined
  mirroredEditorFileIds: ReadonlySet<string>
}): Set<string> {
  return new Set(
    input.files
      .filter(
        (file) =>
          isSameEditorOwner(file, input.worktreeId, input.environmentId) &&
          (file.mode === 'edit' || file.mode === 'markdown-preview') &&
          // Locally opened files have no host counterpart to list them.
          file.mirroredFromRuntimeSession === true &&
          !input.mirroredEditorFileIds.has(file.id)
      )
      .map((file) => file.id)
  )
}
