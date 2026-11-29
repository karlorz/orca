import { expect, it } from 'vitest'
import { formatKeybinding, formatKeybindingList } from './formatting'

it.each(['win32', 'linux'] as const)('labels Shift as text on %s', (platform) => {
  expect(formatKeybinding('Mod+Shift+C', platform)).toEqual(['Ctrl', 'Shift', 'C'])
  expect(formatKeybindingList(['Mod+Shift+C'], platform)).toBe('Ctrl+Shift+C')
  expect(formatKeybinding('DoubleTap+Shift', platform)).toEqual(['Shift', 'Shift'])
})

it('keeps the Mac modifier glyphs', () => {
  expect(formatKeybinding('Mod+Shift+C', 'darwin')).toEqual(['⌘', '⇧', 'C'])
  expect(formatKeybindingList(['Mod+Shift+C'], 'darwin')).toBe('⌘⇧C')
})
