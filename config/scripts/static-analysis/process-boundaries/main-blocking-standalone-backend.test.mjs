import { expect, it } from 'vitest'
import { workerOnlyFiles } from './main-blocking-import-graph.mjs'

it('guards standalone backend SQL as soon as a desktop entry imports it', () => {
  const server = 'src/main/runtime/mobile-cloud-relay/own-mobile-relay-main.ts'
  const sql = 'src/main/runtime/mobile-cloud-relay/own-mobile-relay-security-state-sqlite.ts'
  const desktop = 'src/main/index.ts'
  const graph = new Map([
    [server, [sql]],
    [sql, []],
    [desktop, []]
  ])
  expect(workerOnlyFiles(graph, [sql, desktop], [desktop]).has(sql)).toBe(true)
  graph.set(desktop, [sql])
  expect(workerOnlyFiles(graph, [sql, desktop], [desktop]).has(sql)).toBe(false)
})
