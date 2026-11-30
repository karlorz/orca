import { execFileSync } from 'node:child_process'
import path from 'node:path'

export function buildDevSpeechHelper(repoRoot, macOsDir) {
  try {
    execFileSync(
      process.execPath,
      [
        path.join(repoRoot, 'config', 'scripts', 'build-speech-macos.mjs'),
        '--single-arch',
        '--output',
        path.join(macOsDir, 'orca-speech')
      ],
      { stdio: 'inherit' }
    )
  } catch (error) {
    console.warn(
      `[orca-dev] speech helper build failed (Mac speech dictation unavailable in dev): ${error?.message ?? error}`
    )
  }
}
