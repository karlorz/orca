const reservations = new Map<string, number>()

export function reserveAutomationRunTerminalInput(ptyId: string): void {
  reservations.set(ptyId, (reservations.get(ptyId) ?? 0) + 1)
}

export function releaseAutomationRunTerminalInput(ptyId: string): void {
  const count = reservations.get(ptyId)
  if (count == null) {
    return
  }
  if (count <= 1) {
    reservations.delete(ptyId)
    return
  }
  reservations.set(ptyId, count - 1)
}

export function hasAutomationRunTerminalInputReservation(ptyId: string): boolean {
  return (reservations.get(ptyId) ?? 0) > 0
}
