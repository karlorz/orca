import { isTerminalPanePasteTargetCurrent } from './input/paste/terminal-paste-target-state'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from './pty-transport/pty-transport-types'
import { handleTerminalProgrammaticTextPaste } from './input/paste/terminal-programmatic-text-paste'
import { writeTerminalPastePtyInput } from './input/paste/terminal-pty-paste-writer'
import {
  capDictationBackspaces,
  type TerminalBufferForDictationCap
} from './terminal-dictation-backspace-cap'
import { computeLiveTranscriptDelta } from '../../../../shared/dictation-live-delta'

export type DictationReplaceTextDetail = {
  text?: string
  tabId?: string
  paneId?: number
  backspaces?: number
  liveSegment?: string
}

const replaceChains = new Map<string, Promise<void>>()

function enqueueDictationReplace(key: string, job: () => Promise<boolean>): Promise<boolean> {
  const next = (replaceChains.get(key) ?? Promise.resolve()).then(job, job)
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  replaceChains.set(key, settled)
  void settled.then(() => {
    if (replaceChains.get(key) === settled) {
      replaceChains.delete(key)
    }
  })
  return next.catch(() => false)
}

export function createTerminalDictationReplacer(args: {
  tabId: string
  paneId: number
  getManager: () => PaneManager | null
  getPaneTransports: () => Map<number, PtyTransport>
  focusAfterPaste: () => boolean
}): ((previous: string, next: string) => Promise<boolean>) | null {
  const pane = args
    .getManager()
    ?.getPanes()
    .find((candidate) => candidate.id === args.paneId)
  const transport = args.getPaneTransports().get(args.paneId)
  const ptyId = transport?.getPtyId() ?? null
  if (!pane || !transport) {
    return null
  }
  const isSessionCurrent = (): boolean =>
    isTerminalPanePasteTargetCurrent({
      manager: args.getManager(),
      paneTransports: args.getPaneTransports(),
      paneId: pane.id,
      leafId: pane.leafId,
      transport,
      ptyId
    })
  return (previous, next) => {
    const delta = computeLiveTranscriptDelta(previous, next)
    return handleDictationReplaceTextEvent({
      ...args,
      isSessionCurrent,
      detail: {
        tabId: args.tabId,
        paneId: args.paneId,
        backspaces: delta.deleteGraphemes,
        text: delta.insertText,
        liveSegment: previous
      }
    })
  }
}

export function handleDictationReplaceTextEvent(args: {
  detail: DictationReplaceTextDetail | undefined
  tabId: string
  getManager: () => PaneManager | null
  getPaneTransports: () => Map<number, PtyTransport>
  focusAfterPaste?: () => boolean
  isSessionCurrent?: () => boolean
}): Promise<boolean> {
  const { detail, tabId, getManager, getPaneTransports } = args
  if (!detail || detail.tabId !== tabId) {
    return Promise.resolve(false)
  }
  const manager = getManager()
  if (!manager) {
    return Promise.resolve(false)
  }
  const panes = manager.getPanes()
  const pane =
    typeof detail.paneId === 'number'
      ? (panes.find((candidate) => candidate.id === detail.paneId) ?? null)
      : (manager.getActivePane() ?? panes[0])
  if (!pane) {
    return Promise.resolve(false)
  }
  const transport = getPaneTransports().get(pane.id)
  const ptyId = transport?.getPtyId() ?? null
  const isCurrent = (): boolean =>
    (args.isSessionCurrent?.() ?? true) &&
    isTerminalPanePasteTargetCurrent({
      manager: getManager(),
      paneTransports: getPaneTransports(),
      paneId: pane.id,
      leafId: pane.leafId,
      transport,
      ptyId
    })
  const rawBackspaces = Math.max(0, Math.floor(Number(detail.backspaces) || 0))
  const liveSegment = detail.liveSegment
  const text = typeof detail.text === 'string' ? detail.text : ''
  return enqueueDictationReplace(`${tabId}:${pane.id}`, async () => {
    if (!isCurrent()) {
      return false
    }
    const livePane = pane
    const terminalBuffer = (
      livePane.terminal as { buffer?: { active?: TerminalBufferForDictationCap } } | undefined
    )?.buffer?.active
    const backspaces = capDictationBackspaces({
      buffer: terminalBuffer,
      requestedBackspaces: rawBackspaces,
      liveSegment
    })
    if (backspaces > 0) {
      const accepted = await writeTerminalPastePtyInput(
        transport,
        '\x7f'.repeat(backspaces),
        'driving'
      )
      if (!accepted || !isCurrent()) {
        return false
      }
    }
    if (!text) {
      return true
    }
    return handleTerminalProgrammaticTextPaste({
      detail: { tabId, text, paneId: livePane.id },
      tabId,
      getManager,
      getPaneTransports,
      focusAfterPaste: args.focusAfterPaste
    })
  })
}
