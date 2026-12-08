// @vitest-environment jsdom
// The sidebar's and the side panel's saved widths. Ways it could break: a saved width outside the pane's limits (an old
// value, a hand edit, junk) squeezes the page or the pane; blocked storage throws instead of starting at the default; a
// key press moves the wrong way for a pane on the other side of its separator, or past a limit.
import { fc, test } from '@fast-check/vitest'
import { afterEach, expect, vi } from 'vitest'
import { SIDE_PANEL_WIDTH, SIDEBAR_WIDTH, clampWidth, keyWidth, readWidth, saveWidth } from './pane-width'

afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

test.prop([fc.double({ noNaN: true }), fc.integer({ min: 0, max: 3000 }), fc.integer({ min: 0, max: 3000 })])('a clamped width is a whole pixel inside the limits, the least winning when they cross', (w, a, b) => {
  const min = Math.min(a, b), max = Math.max(a, b)
  const got = clampWidth(w, min, max)
  expect(Number.isInteger(got)).toBe(true)
  expect(got).toBeGreaterThanOrEqual(min)
  expect(got).toBeLessThanOrEqual(max)
  expect(clampWidth(w, max + 1, max)).toBe(max + 1)
})

test('a pane starts at its default, keeps the width it was left at, and reads a saved width inside its limits', () => {
  expect(readWidth(SIDEBAR_WIDTH)).toBe(252)
  expect(readWidth(SIDE_PANEL_WIDTH)).toBe(SIDE_PANEL_WIDTH.initial)
  saveWidth(SIDEBAR_WIDTH, 300.4)
  expect(readWidth(SIDEBAR_WIDTH)).toBe(300)
  saveWidth(SIDEBAR_WIDTH, 9000)
  expect(readWidth(SIDEBAR_WIDTH)).toBe(SIDEBAR_WIDTH.max)
  for (const [raw, want] of [['50', SIDEBAR_WIDTH.min], ['wide', 252], ['', 252], ['Infinity', 252], ['NaN', 252]] as const) {
    localStorage.setItem(SIDEBAR_WIDTH.key, raw)
    expect(readWidth(SIDEBAR_WIDTH), raw).toBe(want)
  }
  // Each pane has its own key.
  saveWidth(SIDE_PANEL_WIDTH, 500)
  expect(readWidth(SIDE_PANEL_WIDTH)).toBe(500)
  expect(SIDE_PANEL_WIDTH.key).not.toBe(SIDEBAR_WIDTH.key)
})

test("storage that can't be read or written says why and starts at the default", () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  saveWidth(SIDEBAR_WIDTH, 300)
  expect(readWidth(SIDEBAR_WIDTH)).toBe(252)
  expect(warn).toHaveBeenCalledTimes(2)
})

test('the keys on a separator: the arrow toward the pane narrows it, Shift moves further, Home and End go to the limits', () => {
  const left = { min: 200, max: 420, grows: 'ArrowRight' } as const
  const right = { min: 360, max: 900, grows: 'ArrowLeft' } as const
  expect(keyWidth('ArrowRight', false, 300, left)).toBe(316)
  expect(keyWidth('ArrowLeft', false, 300, left)).toBe(284)
  expect(keyWidth('ArrowLeft', true, 300, left)).toBe(236)
  expect(keyWidth('ArrowLeft', false, 600, right)).toBe(616)
  expect(keyWidth('ArrowRight', true, 600, right)).toBe(536)
  expect(keyWidth('ArrowLeft', false, 205, left)).toBe(200)
  expect(keyWidth('ArrowRight', true, 890, right)).toBe(826)
  expect(keyWidth('ArrowLeft', true, 890, right)).toBe(900)
  expect(keyWidth('Home', false, 600, right)).toBe(360)
  expect(keyWidth('End', false, 300, left)).toBe(420)
  expect(keyWidth('ArrowUp', false, 300, left)).toBeNull()
  expect(keyWidth('a', false, 300, left)).toBeNull()
})
