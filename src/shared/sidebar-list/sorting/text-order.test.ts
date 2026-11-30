import { expect, it } from 'vitest'
import { compareSidebarText, createSidebarTextComparator } from './text-order'
import { compareWorktreeSortLabel } from './smart-sort'

it('keeps mixed-case, accented and numbered names in the same order on every host', () => {
  const names = ['zebra', 'w10', 'w2', 'W2', 'éclair', 'eclair', 'Eclair', 'ångström', 'angstrom']
  const expected = [
    'angstrom',
    'ångström',
    'Eclair',
    'eclair',
    'éclair',
    'W2',
    'w2',
    'w10',
    'zebra'
  ]
  expect(names.toSorted(compareSidebarText)).toEqual(expected)
  expect(names.toSorted(createSidebarTextComparator())).toEqual(expected)
  expect(compareSidebarText('e\u0301clair', 'éclair')).toBe(0)
  const row = { id: 'same', path: '/same', displayName: 'same' }
  expect(
    compareWorktreeSortLabel({ ...row, hostId: 'local' }, { ...row, hostId: 'ssh:z' })
  ).toBeLessThan(0)
})
