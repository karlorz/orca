import { expect, it } from 'vitest'
import { acceptedRetireExitedSurface } from './retire-exited-surface-receipt'

it('requires an ok writer receipt and original-leaf absence', () => {
  expect(acceptedRetireExitedSurface({ ok: true }, false)).toBe(true)
  expect(acceptedRetireExitedSurface({ ok: true }, true)).toBe(false)
  expect(acceptedRetireExitedSurface({ ok: false }, false)).toBe(false)
})
