import type { ParsedFileLinkLocation } from '../../../../src/shared/file-links/file-link-location'
import type { RuntimeTerminalPathResolution } from '../../../../src/shared/terminal/runtime-terminal-file-path'
import { filesystemPathToFileUri } from '../../../../src/shared/file-links/file-uri-path'
import { createMobileFilePreviewHref } from '../preview/mobile-file-preview-route'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { fileTapOpenRun } from './mobile-file-tap-operations'
import { mapWithConcurrency } from '../../../../src/shared/concurrency/map-with-concurrency'
import { shouldActivateOpenedMobileSessionTab } from '../../session/tabs/opened-mobile-session-tab'
import {
  scheduleOpenedWorktreeTabActivation,
  type FileTapSessionTab
} from './mobile-file-tap-tab-activation'
import { isRendererUnavailableReply } from '../../transport/rpc/renderer-unavailable-reply'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  displayNameFromPath,
  existingFileTapResolution,
  fileTapTransportErrorMessage,
  reportOpenFailure,
  requestFileTapResolution,
  resolvedWorkspaceRootId,
  type OpenMobileFileTapOptions
} from './mobile-file-tap-open-resolution'

export type { FileTapSessionTab }
export type {
  MobileFileTapFailure,
  OpenMobileFileTapOptions
} from './mobile-file-tap-open-resolution'

// Hard-wrap guesses can number in the hundreds; stay far below the page bridge's 64 pending requests.
const FILE_TAP_RESOLVE_CONCURRENCY = 8

export function openMobileFileTap<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>
): void {
  void openMobileFileTapAsync(options).catch((error) => {
    // File taps are best-effort: a failed host resolution should leave terminal
    // focus/input untouched. Surfaces that want feedback pass onOpenFailed.
    const pathText = options.candidates[0]?.pathText ?? ''
    reportOpenFailure(options, {
      kind: 'failed',
      pathText,
      message: fileTapTransportErrorMessage(error, pathText)
    })
  })
}

type FileTapReading = {
  target: ParsedFileLinkLocation
  response: RpcResponse | null
  error: unknown
  resolved: RuntimeTerminalPathResolution | null
}

async function openMobileFileTapAsync<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>
): Promise<void> {
  const readings = await mapWithConcurrency(
    options.candidates,
    FILE_TAP_RESOLVE_CONCURRENCY,
    async (target): Promise<FileTapReading> => {
      // Why: a reading the host cannot answer must not hide a sibling.
      try {
        const response = await requestFileTapResolution(options, target.pathText)
        return {
          target,
          response,
          error: null,
          resolved: existingFileTapResolution(options, response)
        }
      } catch (error) {
        return { target, response: null, error, resolved: null }
      }
    }
  )
  const found = readings.reduce<(typeof readings)[number] | undefined>(
    (best, reading) =>
      reading.resolved && (!best || reading.target.pathText.length > best.target.pathText.length)
        ? reading
        : best,
    undefined
  )
  if (!found?.resolved) {
    const refused = readings.find((reading) => reading.response && !reading.response.ok)
    const rejected = refused ? undefined : readings.find((reading) => reading.error !== null)
    const failed = refused ?? rejected
    const pathText = (failed?.target ?? options.candidates[0])?.pathText ?? ''
    reportOpenFailure(options, {
      kind: failed ? 'failed' : 'unresolved',
      pathText,
      message:
        refused?.response?.ok === false
          ? refused.response.error.message
          : rejected
            ? fileTapTransportErrorMessage(rejected.error, pathText)
            : undefined
    })
    return
  }
  await openResolvedMobileFileTap(options, found.target, found.resolved).catch((error) =>
    reportOpenFailure(options, {
      kind: 'failed',
      pathText: found.target.pathText,
      message: fileTapTransportErrorMessage(error, found.target.pathText),
      resolved: true
    })
  )
}

async function openResolvedMobileFileTap<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>,
  target: ParsedFileLinkLocation,
  resolved: RuntimeTerminalPathResolution
): Promise<void> {
  // Not a failure: the user moved off the source tab mid-resolve.
  if (!shouldActivateOpenedMobileSessionTab(options.getActivationState(false))) {
    return
  }
  const workspaceRootId = resolvedWorkspaceRootId(options, resolved)
  if (workspaceRootId) {
    options.triggerOpenFeedback()
    if (workspaceRootId !== options.worktreeId) {
      options.openWorkspace?.(workspaceRootId)
    }
    return
  }
  const resolvedWorktreeId = resolved.worktree?.trim() || options.worktreeId
  const resolvedWorktree = `id:${resolvedWorktreeId}`
  const resolvedWorktreeName =
    resolvedWorktreeId === options.worktreeId ? options.worktreeName : undefined

  if (resolved.openTarget?.kind === 'absolute-file') {
    options.triggerOpenFeedback()
    options.pushPreviewRoute(
      createMobileFilePreviewHref({
        hostId: options.hostId,
        worktreeId: resolvedWorktreeId,
        source: 'terminalArtifact',
        absolutePath: resolved.openTarget.absolutePath,
        grantId: resolved.openTarget.grantId,
        pathText: target.pathText,
        ...(options.cwd && options.cwd.trim().length > 0 ? { cwd: options.cwd } : {}),
        ...(options.terminalHandle && options.terminalHandle.trim().length > 0
          ? { terminal: options.terminalHandle }
          : {}),
        ...(options.nativeChatContext
          ? {
              nativeChatTab: options.nativeChatContext.tabId,
              nativeChatSession: options.nativeChatContext.sessionId
            }
          : {}),
        name: displayNameFromPath(resolved.openTarget.absolutePath),
        ...(target.line !== null ? { line: String(target.line) } : {}),
        ...(target.column !== null ? { column: String(target.column) } : {}),
        ...(resolvedWorktreeName ? { worktreeName: resolvedWorktreeName } : {})
      })
    )
    return
  }

  const openedPath =
    resolved.openTarget?.kind === 'worktree-file'
      ? resolved.openTarget.relativePath
      : resolved.relativePath
  if (!openedPath) {
    reportOpenFailure(options, { kind: 'failed', pathText: target.pathText, resolved: true })
    return
  }
  options.triggerOpenFeedback()
  const pushWorktreePreview = (): void =>
    options.pushPreviewRoute(
      createMobileFilePreviewHref({
        hostId: options.hostId,
        worktreeId: resolvedWorktreeId,
        source: 'worktree',
        relativePath: openedPath,
        name: displayNameFromPath(openedPath),
        ...(target.line !== null ? { line: String(target.line) } : {}),
        ...(target.column !== null ? { column: String(target.column) } : {}),
        ...(resolvedWorktreeName ? { worktreeName: resolvedWorktreeName } : {})
      })
    )
  if (resolvedWorktreeId !== options.worktreeId || target.line !== null || target.column !== null) {
    pushWorktreePreview()
    return
  }
  if (
    options.openBrowser &&
    classifyMobileArtifact(openedPath) === 'html' &&
    resolved.openTarget?.kind === 'worktree-file' &&
    resolved.openTarget.provider === 'local'
  ) {
    options.openBrowser(filesystemPathToFileUri(resolved.openTarget.absolutePath))
    return
  }
  const openResponse = await fileTapOpenRun.request(
    options.client,
    { worktree: resolvedWorktree, relativePath: openedPath },
    { timeoutMs: 15_000 }
  )
  // Why: a host with no desktop window opens no editor tabs; the preview route reads the file through files.read.
  if (isRendererUnavailableReply(openResponse)) {
    // Not a failure: the user moved off the source tab during the call.
    if (!shouldActivateOpenedMobileSessionTab(options.getActivationState(false))) {
      return
    }
    pushWorktreePreview()
    return
  }
  const opened = fileTapOpenRun.interpret(openResponse)
  if (!opened.accepted) {
    reportOpenFailure(options, {
      kind: 'failed',
      pathText: target.pathText,
      message: openResponse.ok ? undefined : openResponse.error.message,
      resolved: true
    })
    return
  }
  if (!opened.value.opened) {
    reportOpenFailure(options, { kind: 'failed', pathText: target.pathText, resolved: true })
    return
  }
  scheduleOpenedWorktreeTabActivation(options, openedPath)
}
