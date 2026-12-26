export type AutomationRunTerminalClosingClaim = {
  ptyId: string
  incarnationId: string
  operationId: string
}

const claims = new Map<string, AutomationRunTerminalClosingClaim>()

function claimKey(ptyId: string, incarnationId: string): string {
  return `${ptyId}\0${incarnationId}`
}

export function acquireAutomationRunTerminalClosing(
  claim: AutomationRunTerminalClosingClaim
): boolean {
  const key = claimKey(claim.ptyId, claim.incarnationId)
  const existing = claims.get(key)
  if (existing) {
    return existing.operationId === claim.operationId
  }
  claims.set(key, claim)
  return true
}

export function releaseAutomationRunTerminalClosing(
  claim: AutomationRunTerminalClosingClaim
): boolean {
  const key = claimKey(claim.ptyId, claim.incarnationId)
  const existing = claims.get(key)
  if (!existing || existing.operationId !== claim.operationId) {
    return false
  }
  claims.delete(key)
  return true
}

export function automationRunTerminalClosingClaim(
  ptyId: string,
  incarnationId?: string
): AutomationRunTerminalClosingClaim | null {
  if (incarnationId) {
    return claims.get(claimKey(ptyId, incarnationId)) ?? null
  }
  for (const claim of claims.values()) {
    if (claim.ptyId === ptyId) {
      return claim
    }
  }
  return null
}

export function isAutomationRunTerminalClosing(ptyId: string, incarnationId?: string): boolean {
  return automationRunTerminalClosingClaim(ptyId, incarnationId) !== null
}

export function keepRefusedByAutomationRunTerminalClosing(
  ptyId: string,
  incarnationId: string,
  operationId?: string
): boolean {
  const existing = claims.get(claimKey(ptyId, incarnationId))
  if (!existing) {
    return false
  }
  return operationId === undefined || existing.operationId === operationId
}
