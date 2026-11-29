import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const buildScript = fileURLToPath(new URL('./build-native-for-platform.mjs', import.meta.url))

it('keeps speech-macos sequential after the parallel helpers', () => {
  const source = readFileSync(buildScript, 'utf8')
  const parallel = source.indexOf("'build:computer-macos'")
  const speech = source.indexOf("runPnpmScriptSync('build:speech-macos')")
  expect(parallel).toBeGreaterThan(-1)
  expect(speech).toBeGreaterThan(source.indexOf('await Promise.all'))
  expect(speech).toBeGreaterThan(parallel)
})
