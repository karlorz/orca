import { expect } from 'vitest'
import type { Mock } from 'vitest'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { createRuntimeEnvironmentStatusOwnerRegistry } from './status/runtime-environment-status-owner-registry'

type StatusTransports = Parameters<typeof createRuntimeEnvironmentStatusOwnerRegistry>[0]

/** Keep the production status registry and replace only its transport. */
export function withRuntimeStatusOwners<T extends StatusTransports>(transport: T) {
  const close: StatusTransports['closeRemoteRuntimeRequestConnection'] = (...args) => {
    registry.retireRuntimeEnvironmentStatusOwner(args[0])
    transport.closeRemoteRuntimeRequestConnection(...args)
  }
  const registry = createRuntimeEnvironmentStatusOwnerRegistry({
    ...transport,
    closeRemoteRuntimeRequestConnection: close
  })
  return { ...transport, ...registry, closeRemoteRuntimeRequestConnection: close }
}

export function pairingCode(
  endpoint = 'ws://127.0.0.1:6768',
  { deviceToken = 'device-token', keyByte = 1 }: { deviceToken?: string; keyByte?: number } = {}
): string {
  return encodePairingOffer({
    v: 2,
    endpoint,
    deviceToken,
    publicKeyB64: Buffer.from(new Uint8Array(32).fill(keyByte)).toString('base64')
  })
}

export function channelHandlerLookup(handleMock: Mock) {
  return function handler<TArgs, TResult>(
    channel: string
  ): (_event: unknown, args: TArgs) => TResult | Promise<TResult> {
    const match = handleMock.mock.calls.find((call) => call[0] === channel)
    expect(match).toBeTruthy()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC registration stores the handler for the exact channel selected above.
    return match![1] as (_event: unknown, args: TArgs) => TResult | Promise<TResult>
  }
}
