import { randomUUID } from 'node:crypto'

export type AutomationRunTerminalClosingClaim = {
  ptyId: string
  incarnationId: string
  operationId: string
}

export type AutomationRunTerminalClosingToken = AutomationRunTerminalClosingClaim & {
  ownerId: string
}

const claims = new Map<string, AutomationRunTerminalClosingToken>()

function claimKey(ptyId: string, incarnationId: string): string {
  return `${ptyId}\0${incarnationId}`
}

export function acquireAutomationRunTerminalClosing(
  claim: AutomationRunTerminalClosingClaim
): AutomationRunTerminalClosingToken | null {
  const key = claimKey(claim.ptyId, claim.incarnationId)
  if (claims.has(key)) {
    return null
  }
  const token: AutomationRunTerminalClosingToken = { ...claim, ownerId: randomUUID() }
  claims.set(key, token)
  return token
}

export function releaseAutomationRunTerminalClosing(
  token: AutomationRunTerminalClosingToken
): boolean {
  const key = claimKey(token.ptyId, token.incarnationId)
  const existing = claims.get(key)
  if (!existing || existing.ownerId !== token.ownerId) {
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
