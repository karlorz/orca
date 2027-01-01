import type { RuntimeNativeChatFileContext } from '../../../../src/shared/native-chat/file-access/native-chat-file-context'
import type { RuntimeTerminalPathResolution } from '../../../../src/shared/terminal/runtime-terminal-file-path'
import { translate as t } from '../../i18n/mobile-i18n'
import { createMobileFilePreviewHref } from '../preview/mobile-file-preview-route'
import { terminalArtifactPathResolve as fileTapPathResolve } from '../preview/mobile-file-preview-operations'
import {
  shouldActivateOpenedMobileSessionTab,
  type OpenedMobileSessionTabActivationState
} from '../../session/tabs/opened-mobile-session-tab'
import type { FileTapSessionTab } from './mobile-file-tap-tab-activation'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { ParsedFileLinkLocation } from '../../../../src/shared/file-links/file-link-location'

export type MobileFileTapFailure = {
  kind: 'unresolved' | 'failed'
  pathText: string
  message?: string
  // True once a candidate resolved as an existing file and the follow-up open call failed.
  resolved?: boolean
}

export type OpenMobileFileTapOptions<T extends FileTapSessionTab> = {
  client: UnvalidatedRpcRequestPort
  hostId: string
  worktreeId: string
  worktreeName?: string
  terminalHandle?: string | null
  cwd?: string | null
  nativeChatContext?: RuntimeNativeChatFileContext | null
  // Every reading of the tapped text; like desktop, the longest that exists opens.
  candidates: readonly ParsedFileLinkLocation[]
  pushPreviewRoute: (href: ReturnType<typeof createMobileFilePreviewHref>) => void
  openBrowser?: (url: string) => void
  triggerOpenFeedback: () => void
  fetchSessionTabs: () => Promise<void>
  getSessionTabs: () => readonly T[]
  getActiveSessionTabId: () => string | null
  getActivationState: (activated: boolean) => OpenedMobileSessionTabActivationState
  switchSessionTab: (tab: T) => void
  scheduleDelayedAction: (callback: () => void, delayMs: number) => unknown
  // Callers choose whether unresolved guesses need feedback.
  onOpenFailed?: (failure: MobileFileTapFailure) => void
  // Given by surfaces where a link to another workspace's root should open that workspace.
  openWorkspace?: (worktreeId: string) => void
}

const FILE_TAP_TIMEOUT_PATTERN = /timed?\s*out|\bETIMEDOUT\b/i
const RAW_TRANSPORT_DETAIL_PATTERN =
  /\n|\bat \S+ \(|\(node:|\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+\b/

export function requestFileTapResolution<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>,
  pathText: string
) {
  return fileTapPathResolve.request(
    options.client,
    {
      worktree: `id:${options.worktreeId}`,
      pathText,
      // Why: opts into sibling-workspace resolutions; this caller honors resolved.worktree.
      crossWorkspace: true,
      forSave: false,
      ...(options.terminalHandle && options.terminalHandle.trim().length > 0
        ? { terminal: options.terminalHandle }
        : {}),
      ...(options.cwd && options.cwd.trim().length > 0 ? { cwd: options.cwd } : {}),
      ...(options.nativeChatContext ? { nativeChatContext: options.nativeChatContext } : {})
    },
    { timeoutMs: 10_000 }
  )
}

export function resolvedWorkspaceRootId<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>,
  resolved: RuntimeTerminalPathResolution
): string | null {
  const worktreeId = resolved.worktree?.trim()
  return options.openWorkspace && resolved.isDirectory && resolved.relativePath === '' && worktreeId
    ? worktreeId
    : null
}

export function fileTapTransportErrorMessage(error: unknown, pathText: string): string | undefined {
  const raw = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  ).trim()
  if (FILE_TAP_TIMEOUT_PATTERN.test(raw)) {
    return pathText
      ? t('files.markdownFileLink.timedOut', 'Timed out opening {{path}}', { path: pathText })
      : t('files.markdownFileLink.timedOutHost', 'Timed out waiting for the host')
  }
  return !raw || RAW_TRANSPORT_DETAIL_PATTERN.test(raw) || raw.length > 160 ? undefined : raw
}

export function existingFileTapResolution<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>,
  response: RpcResponse | null
): RuntimeTerminalPathResolution | null {
  const accepted = response ? fileTapPathResolve.interpret(response) : null
  if (!accepted?.accepted) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
  const resolved = accepted.value as RuntimeTerminalPathResolution
  return resolved.exists && (!resolved.isDirectory || resolvedWorkspaceRootId(options, resolved))
    ? resolved
    : null
}

export function reportOpenFailure<T extends FileTapSessionTab>(
  options: OpenMobileFileTapOptions<T>,
  failure: MobileFileTapFailure = {
    kind: 'failed',
    pathText: options.candidates[0]?.pathText ?? ''
  }
): void {
  if (
    options.onOpenFailed &&
    shouldActivateOpenedMobileSessionTab(options.getActivationState(false))
  ) {
    options.onOpenFailed(failure)
  }
}

function lastNonEmptyPathSegment(path: string): string | undefined {
  const parts = path.split(/[\\/]/)
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i]) {
      return parts[i]
    }
  }
  return undefined
}

export function displayNameFromPath(path: string): string | undefined {
  return lastNonEmptyPathSegment(path)
}
