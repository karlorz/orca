import { expect, it } from 'vitest'
import { readWorkerAutoCloseReply } from './worker-auto-close'

it('preserves saved:false on kept automation state', () => {
  expect(
    readWorkerAutoCloseReply({
      autoClose: { kept: true, automation: true, saved: false }
    })
  ).toEqual({ kept: true, automation: true, saved: false })
})

it('omits saved on ordinary kept worker state', () => {
  expect(readWorkerAutoCloseReply({ autoClose: { kept: true } })).toEqual({ kept: true })
})
