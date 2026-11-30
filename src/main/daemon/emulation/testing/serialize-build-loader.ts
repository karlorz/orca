import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SerializeAddon } from '@xterm/addon-serialize'

export type NamedSerializer = { name: string; create: () => SerializeAddon }

export function loadSerializerBuild(name: string, path: string): NamedSerializer {
  // Bun imports .txt as text; materialize the pinned bundle as CommonJS without changing its bytes.
  const directory = path.endsWith('.cjs.txt')
    ? mkdtempSync(join(tmpdir(), 'orca-serializer-'))
    : null
  const modulePath = directory ? join(directory, 'baseline.cjs') : path
  try {
    if (directory) {
      writeFileSync(modulePath, readFileSync(path))
    }
    const loaded: { SerializeAddon: typeof SerializeAddon } = createRequire(
      new URL('../../serialize-grid-roundtrip.ts', import.meta.url)
    )(modulePath)
    return { name, create: () => new loaded.SerializeAddon() }
  } finally {
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
    }
  }
}
