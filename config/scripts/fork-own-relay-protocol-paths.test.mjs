import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  loadOwnRelayProtocolPathConfig,
  pathMatchesOwnRelayProtocolAllowlist,
  staleOwnRelayProtocolIncludeGlobs
} from './fork-own-relay-protocol-paths.mjs'

const projectDir = resolve(import.meta.dirname, '../..')

describe('own-relay protocol path allowlist', () => {
  const config = loadOwnRelayProtocolPathConfig(projectDir)

  it('matches host-proof, phone protocol, and rpc relay-transport', () => {
    expect(
      pathMatchesOwnRelayProtocolAllowlist(
        'src/main/runtime/mobile-cloud-relay/relay-host-proof.ts',
        config
      )
    ).toBe(true)
    expect(
      pathMatchesOwnRelayProtocolAllowlist(
        'src/shared/remote-runtime/relay/mobile-relay-phone-protocol.ts',
        config
      )
    ).toBe(true)
    expect(
      pathMatchesOwnRelayProtocolAllowlist(
        'src/main/runtime/rpc/transports/relay-transport.ts',
        config
      )
    ).toBe(true)
  })

  it('matches relocated mobile pairing and relay client owners', () => {
    for (const path of [
      'mobile/src/pairing/pre-profile-pairing-coordinator.ts',
      'mobile/src/transport/relay/relay-recovery-failure-count.ts',
      'mobile/src/transport/encryption/mobile-relay-client-platform.ts',
      'src/shared/remote-runtime/relay/client/relay-e2ee-link.ts',
      'src/main/orca-profiles/cloud-session/profile-cloud-session-store.ts'
    ]) {
      expect(pathMatchesOwnRelayProtocolAllowlist(path, config)).toBe(true)
    }
  })

  it('does not match SSH PTY daemon or hook-relay files', () => {
    expect(
      pathMatchesOwnRelayProtocolAllowlist('src/relay/pty-source-credit-ledger.ts', config)
    ).toBe(false)
    expect(pathMatchesOwnRelayProtocolAllowlist('src/shared/agent-hook-relay.ts', config)).toBe(
      false
    )
    expect(
      pathMatchesOwnRelayProtocolAllowlist(
        'src/main/runtime/mobile-cloud-relay/own-mobile-relay-http.ts',
        config
      )
    ).toBe(false)
  })

  it('reports no stale include globs against the live tree', () => {
    expect(staleOwnRelayProtocolIncludeGlobs(projectDir, config)).toEqual([])
  })
})
