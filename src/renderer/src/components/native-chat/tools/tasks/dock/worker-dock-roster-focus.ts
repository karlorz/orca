export function workerDockRowFromEventTarget(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('[data-worker-dock-row]') : null
}

export function workerDockFocusedRowId(_root: HTMLElement | null): string | null {
  return (
    document.activeElement?.closest<HTMLElement>('[data-worker-dock-row]')?.dataset.workerDockRow ??
    null
  )
}

export function workerDockContainsActiveElement(root: HTMLElement | null): boolean {
  return Boolean(root?.contains(document.activeElement))
}

export function applyWorkerDockRosterFocusCapture(
  event: { target: EventTarget | null },
  expanded: boolean,
  hold: () => void,
  rememberFocus: (rowId: string, pane: Element | null) => void,
  setFocused: (rowId: string | null) => void
): void {
  if (expanded) {
    hold()
  }
  const row = workerDockRowFromEventTarget(event.target)
  if (!row) {
    return
  }
  const rowId = row.dataset.workerDockRow ?? null
  setFocused(rowId)
  if (rowId) {
    rememberFocus(rowId, row.closest('[data-native-chat-root]'))
  }
  row.scrollIntoView({ block: 'nearest' })
}

export function applyWorkerDockRosterBlurCapture(
  root: HTMLElement | null,
  forgetFocus: () => void,
  setFocused: (rowId: string | null) => void,
  release: () => void
): void {
  queueMicrotask(() => {
    if (!workerDockContainsActiveElement(root)) {
      forgetFocus()
    }
    setFocused(workerDockFocusedRowId(root))
    release()
  })
}
