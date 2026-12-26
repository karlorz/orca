export type AutomationRunTerminalClosingClaim = {
  ptyId: string
  incarnationId: string
  operationId: string
}

const claims = new Map<string, AutomationRunTerminalClosingClaim>()

export function acquireAutomationRunTerminalClosing(
  claim: AutomationRunTerminalClosingClaim
): boolean {
  const existing = claims.get(claim.ptyId)
  if (existing) {
    return (
      existing.ptyId === claim.ptyId &&
      existing.incarnationId === claim.incarnationId &&
      existing.operationId === claim.operationId
    )
  }
  claims.set(claim.ptyId, claim)
  return true
}

export function releaseAutomationRunTerminalClosing(
  claim: AutomationRunTerminalClosingClaim
): boolean {
  const existing = claims.get(claim.ptyId)
  if (
    !existing ||
    existing.incarnationId !== claim.incarnationId ||
    existing.operationId !== claim.operationId
  ) {
    return false
  }
  claims.delete(claim.ptyId)
  return true
}

export function automationRunTerminalClosingClaim(
  ptyId: string
): AutomationRunTerminalClosingClaim | null {
  return claims.get(ptyId) ?? null
}

export function isAutomationRunTerminalClosing(ptyId: string): boolean {
  return claims.has(ptyId)
}

export function keepRefusedByAutomationRunTerminalClosing(
  ptyId: string,
  incarnationId: string
): boolean {
  const existing = claims.get(ptyId)
  return Boolean(existing && existing.incarnationId === incarnationId)
}
