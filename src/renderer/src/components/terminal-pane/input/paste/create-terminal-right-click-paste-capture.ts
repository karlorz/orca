import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import {
  claimTerminalRightClickPasteMouseDown,
  isTerminalRightClickPasteGesture
} from './terminal-right-click-paste-gesture'

export function createTerminalRightClickPasteCapture({
  rightClickToPaste,
  findClickedPane
}: {
  rightClickToPaste: boolean
  findClickedPane: (target: EventTarget | null) => ManagedPane | null
}) {
  const onMouseDownCapture = (event: React.MouseEvent<HTMLDivElement>): void => {
    const clickedPane = findClickedPane(event.target)
    if (
      !isTerminalRightClickPasteGesture(
        event,
        rightClickToPaste,
        clickedPane?.terminal.modes.mouseTrackingMode
      )
    ) {
      return
    }
    if (clickedPane) {
      claimTerminalRightClickPasteMouseDown(event, clickedPane.terminal)
    }
  }
  return { onMouseDownCapture }
}
