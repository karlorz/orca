import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { hasPtySerializer } from '../../snapshots/pty-buffer-serializer'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
export function declareSpawnSerializer(
  runtimeEnvironmentId: string | null | undefined,
  cacheKey: string
) {
  // Declare before spawn to suppress daemon seeding; ordered Electron IPC needs no await, and the captured generation later settles/clears ownership (docs/mobile-prefer-renderer-scrollback.md).
  const preSignalPromise = runtimeEnvironmentId
    ? Promise.resolve(null)
    : window.api.pty.declarePendingPaneSerializer(cacheKey).catch(() => null)
  const clearPreSignaledSerializer = (): void => {
    // Slow serializer declarations must not block successor spawns; finish disposed pre-bind cleanup independently.
    void preSignalPromise.then((gen) => {
      if (typeof gen === 'number') {
        void window.api.pty.clearPendingPaneSerializer(cacheKey, gen).catch(() => {})
      }
    })
  }

  return { preSignalPromise, clearPreSignaledSerializer }
}

export function settleBoundSpawnSerializer(
  session: ConnectPanePtySession,
  resolvedPtyId: string,
  gen: number | null
): void {
  // Bound PTYs own their serializer even after rejected declaration; generation only settles pending declaration state.
  if (resolvedPtyId) {
    if (!isRemoteRuntimePtyId(resolvedPtyId) || !hasPtySerializer(resolvedPtyId)) {
      session.registerPaneSerializerFor(resolvedPtyId)
    }
    if (typeof gen === 'number') {
      void window.api.pty.settlePaneSerializer(session.cacheKey, gen).catch(() => {})
    }
  }
}
