import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SerializeAddon } from '@xterm/addon-serialize'

export type NamedSerializer = { name: string; create: () => SerializeAddon }

export async function loadSerializerBuild(name: string, path: string): Promise<NamedSerializer> {
  // Bun imports .txt as text; materialize the pinned bundle as CommonJS without changing its bytes.
  const directory = path.endsWith('.cjs.txt')
    ? await mkdtemp(join(tmpdir(), 'orca-serializer-'))
    : null
  const modulePath = directory ? join(directory, 'baseline.cjs') : path
  try {
    if (directory) {
      await writeFile(modulePath, await readFile(path))
    }
    const loaded: { SerializeAddon: typeof SerializeAddon } = createRequire(
      new URL('../../serialize-grid-roundtrip.ts', import.meta.url)
    )(modulePath)
    return { name, create: () => new loaded.SerializeAddon() }
  } finally {
    if (directory) {
      await rm(directory, { recursive: true, force: true })
    }
  }
}
