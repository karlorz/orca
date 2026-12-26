export function acceptedRetireExitedSurface(
  reply: { ok: boolean },
  originalLeafPresent: boolean
): boolean {
  return reply.ok === true && originalLeafPresent === false
}
