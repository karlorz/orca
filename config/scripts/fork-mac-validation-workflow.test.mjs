import { describe, expect, it } from 'vitest'
import { requireBothMacSliceEvidence, requireForkSignature } from './verify-fork-mac-package.mjs'

describe('actual both-slice evidence', () => {
  const log = ['x64', 'arm64']
    .map(
      (arch) =>
        `[verify-packaged-daemon-entry] OK — ${arch} terminal host served a PTY\n[macos-terminal-host] OK — /fixture/Orca Terminal Host.app (${arch}, macOS 13.5+)`
    )
    .join('\n')
  it('requires existing actual PTY and helper signature success for each architecture', () => {
    expect(() => requireBothMacSliceEvidence(log)).not.toThrow()
    for (const line of log.split('\n')) {
      expect(() => requireBothMacSliceEvidence(log.replace(line, 'skipped'))).toThrow()
    }
    expect(() => requireBothMacSliceEvidence('echo OK 42')).toThrow()
  })
  it('requires exact existing authority and rejects ad-hoc signing', () => {
    expect(() => requireForkSignature('Authority=Orca Fork (karlorz)\n')).not.toThrow()
    expect(() => requireForkSignature('Authority=Orca Fork (karlorz) attacker')).toThrow()
    expect(() => requireForkSignature('flags=0x2(adhoc)\nAuthority=Orca Fork (karlorz)')).toThrow()
  })
})
