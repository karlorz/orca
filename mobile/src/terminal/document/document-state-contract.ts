import type { TerminalKittyKeyboardModeTracker } from '../../../../src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { TerminalLaidOutCellBox } from '../viewport/terminal-cell-box'
import type { TerminalFontStyle } from '../preferences/terminal-font-style'

import type { TerminalDocumentHostSeams } from './document-host-seams'
import type {
  TerminalDocumentDisposable,
  TerminalDocumentTerminal,
  TerminalDocumentTheme,
  TerminalDocumentWebglAddon,
  TerminalInitialOscLink
} from './document-terminal-shape'
import type { TerminalMouseGesture } from './surface-input/mouse-click-drag'
import type { TerminalTouchState } from './surface-input/surface-touch-gestures'
import type { TerminalTouchDispatch } from './surface-input/tap-dispatch'
import type { TerminalDocumentThemeMessage } from './engine/terminal-theme'

export type TerminalDocumentState = {
  term: TerminalDocumentTerminal | null
  // Pan is measured in viewport pixels.
  panX: number
  panY: number
  terminalGeneration: number
  termObserverDisposables: TerminalDocumentDisposable[]
  initRows: number
  webglAddon: TerminalDocumentWebglAddon | null
  webglRecoveryTimer: ReturnType<typeof setTimeout> | null
  terminalThemeInput: TerminalDocumentThemeMessage
  // Carry sub-line wheel travel between events; touch scroll resets it.
  wheelAccumDeltaY: number
  defaultTheme: TerminalDocumentTheme
  terminalTheme: TerminalDocumentTheme
  terminalMinimumContrastRatio: number
  // The desktop's Scrollback Rows and Word Separator settings, as the host reported them.
  scrollbackRows: number
  wordSeparator: string
  initialOscLinks: TerminalInitialOscLink[]
  initialOscLinkRowOffset: number
  lastEmittedModes: TerminalDocumentModes
  everReady: boolean
  // Encoding is proven by 1006/1016, RIS or live tracking enable, never guessed from replay.
  mouseEncodingKnown: boolean
  // Retain a chunk tail because DECSET can span writes.
  mouseModeScanTail: string
  trackedMouseTrackingMode: string
  sgrMouseMode: boolean
  sgrMousePixelsMode: boolean
  keyboardModes: TerminalKittyKeyboardModeTracker
  scrollIndicatorHideTimer: ReturnType<typeof setTimeout> | null
  // Last scrolled-up state sent to native (null: none yet, so a reloaded document always reports one).
  reportedScrolledUp: boolean | null
  handledMessageIds: number[]
  currentTextScale: number
  // The family xterm draws with; a bundled font joins it only once loaded, so cells are never measured on a fallback.
  terminalFontFamily: string
  terminalFontStyle: TerminalFontStyle
  // Settles once the picked bundled face is drawn with; the first fit waits for it.
  terminalFontLoad: Promise<void> | null
  firstDataPending: boolean
  reportedCellBox: TerminalLaidOutCellBox | null
  activeAltScreenSnapshot: boolean
  currentScale: number
  userScale: number
  // Remember incomplete selectors across queued chunks.
  statusDotPendingSelector: boolean
  writeQueue: TerminalWriteQueueEntry[]
  writeQueueHead: number
  writesDraining: boolean
  afterDrainCallbacks: (() => void)[]
  ready: boolean
  smoothScrollOffsetY: number
  pendingNormalScrollDeltaY: number
  normalScrollFrameId: number | null
  selMenu: HTMLElement | null
  btnCopy: HTMLElement | null
  btnSelAll: HTMLElement | null
  edgeScrollTimer: ReturnType<typeof setInterval> | null
  edgeScrollDir: number
  edgeScrollClientX: number
  edgeScrollClientY: number
  initialOscLinkEvictionReady: boolean
  selectionOverlay: HTMLElement | null
  handleStart: HTMLElement | null
  handleEnd: HTMLElement | null
  selMode: string
  sel: TerminalDocumentSelection | null
  longPressTimer: ReturnType<typeof setTimeout> | null
  longPressOrigin: TerminalDocumentTouchOrigin | null
  interactionActive: boolean
  tapCandidate: TerminalDocumentTapCandidate | null
  bottomRowBackdrop: string
  container: HTMLElement | null
  surface: HTMLElement | null
  pendingTerm: TerminalDocumentTerminal | null
  // The anchor the pending replay will restore; null after a clear or an alternate-screen snapshot.
  pendingReplayScrollAnchorRows: number | null
  committedTerm: TerminalDocumentTerminal | null
  provisionalTerm: TerminalDocumentTerminal | null
  committedSurface: HTMLElement | null
  pendingSurface: HTMLElement | null
  scrollIndicator: HTMLElement | null
  scrollThumb: HTMLElement | null
  terminalDataRepliesEnabled: boolean
  rewrappingRows: boolean
  nonFatalErrorNotifies: number
  uninstallErrorReporter: (() => void) | null
  uninstallHostTransport: (() => void) | null
  cancelFontReadiness: (() => void) | null
  removeViewportRefit: (() => void) | null
  removeTapDispatch: (() => void) | null
  removeWebglRecovery: (() => void) | null
  fitRetryToken: number
  hostFrame: { width: number; height: number } | null
  fitPending: string | null
  mouseGesture: TerminalMouseGesture | null
  touchDispatch: TerminalTouchDispatch
  touchGesture: TerminalTouchState
  scheduledFrames: number[]
  framesStopped: boolean
  /** `host-notify` / bridge post: pending ReactNativeWebView delivery retries. */
  hostPostRetryTimers: Set<ReturnType<typeof setTimeout>>
  /** `host-notify` / bridge post: true after stop; further posts and retries no-op. */
  hostPostStopped: boolean
}

export type TerminalDocumentScope = TerminalDocumentState & TerminalDocumentHostSeams

export type TerminalDocumentSelection = {
  anchor: { row: number; col: number }
  focus: { row: number; col: number }
  activeHandle: string | null
}

export type TerminalDocumentTouchOrigin = { x: number; y: number; identifier: number }

export type TerminalDocumentTapCandidate = TerminalDocumentTouchOrigin & { t: number }

export type TerminalDocumentModes = {
  bracketedPasteMode: boolean
  altScreen: boolean
  mouseTrackingMode: string
  sgrMouseMode: boolean
  sgrMousePixelsMode: boolean
  applicationCursorKeysMode: boolean
  kittyKeyboardFlags: number
  modifyOtherKeys: number
}

export type TerminalWriteQueueEntry = string | (() => void) | undefined
