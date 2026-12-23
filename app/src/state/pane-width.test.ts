// @vitest-environment jsdom
// The sidebar's and the side panel's saved widths. Ways it could break: a saved width outside the pane's limits (an old
// value, a hand edit, junk) squeezes the page or the pane; blocked storage throws instead of starting at the default; a panel
// opened at its kept width in a mid-size window leaves the chat or the sidebar less than their least.
import { fc, test } from '@fast-check/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHAT_MIN_WIDTH, SIDE_PANEL_WIDTH, SIDEBAR_WIDTH, clampWidth, fitWidths, readPanelWidth, readWidth, saveWidth, splitFits, splitWidths } from './pane-width'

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
  expect(readPanelWidth(1188)).toBe(500)
  expect(SIDE_PANEL_WIDTH.key).not.toBe(SIDEBAR_WIDTH.key)
})

// The room beside a 252px sidebar in windows of 1280, 1440, 1920 and 3000px.
test.each([[1028, 648], [1188, 772], [1668, 1084], [2748, 1600]])('with no kept width, %ipx of room opens the side panel at %ipx: wider than the chat, which keeps its least', (room, want) => {
  expect(readPanelWidth(room)).toBe(want)
  expect(room - want).toBeGreaterThanOrEqual(CHAT_MIN_WIDTH)
})

test("storage that can't be read or written says why and starts at the default", () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  saveWidth(SIDEBAR_WIDTH, 300)
  expect(readWidth(SIDEBAR_WIDTH)).toBe(252)
  expect(warn).toHaveBeenCalledTimes(2)
})

describe('splitFits', () => {
  // The sidebar, the chat and the panel at their least: 200 + 380 + 360 with the sidebar out, 62 + 380 + 360 at its rail.
  it.each([
    [940, false, true], [939, false, false], [800, false, false], [761, false, false],
    [802, true, true], [801, true, false], [1440, false, true], [1440, true, true],
  ])('a %ipx window, sidebar a rail %s: the panel fits beside the chat %s', (width, rail, fits) => {
    expect(splitFits(width, rail)).toBe(fits)
  })
})

describe('splitWidths', () => {
  it('a 1100px window opens a 640px panel at 468px, so the 252px sidebar and the chat keep theirs', () => {
    expect(splitWidths(1100, { sidebar: 252, panel: 640 })).toEqual({ sidebar: 252, panel: 468 })
  })
  it('a window with room for every kept width changes none of them', () => {
    expect(splitWidths(1440, { sidebar: 252, panel: 640 })).toEqual({ sidebar: 252, panel: 640 })
  })
  it('a wide sidebar narrows only once the panel is at its least', () => {
    expect(splitWidths(1100, { sidebar: 420, panel: 640 })).toEqual({ sidebar: 360, panel: 360 })
  })

  test.prop([
    fc.integer({ min: SIDEBAR_WIDTH.min + CHAT_MIN_WIDTH + SIDE_PANEL_WIDTH.min, max: 3000 }),
    fc.integer({ min: SIDEBAR_WIDTH.min, max: SIDEBAR_WIDTH.max }),
    fc.integer({ min: SIDE_PANEL_WIDTH.min, max: SIDE_PANEL_WIDTH.max }),
  ])('in any window the split fits, every pane keeps its least and fills it, and none grows past its kept width', (width, sidebar, panel) => {
    const got = splitWidths(width, { sidebar, panel })
    expect(width - got.sidebar - got.panel).toBeGreaterThanOrEqual(CHAT_MIN_WIDTH)
    expect(got.sidebar).toBeGreaterThanOrEqual(SIDEBAR_WIDTH.min)
    expect(got.panel).toBeGreaterThanOrEqual(SIDE_PANEL_WIDTH.min)
    expect(got.sidebar).toBeLessThanOrEqual(sidebar)
    expect(got.panel).toBeLessThanOrEqual(panel)
    // The panel gives way first: the sidebar narrows only when the panel is already at its least.
    if (got.sidebar < sidebar) expect(got.panel).toBe(SIDE_PANEL_WIDTH.min)
    if (sidebar + CHAT_MIN_WIDTH + panel <= width) expect(got).toEqual({ sidebar, panel })
  })
})

describe('fitWidths', () => {
  const kept = { sidebar: 252, panel: 640 }
  // The split at 1100px after the panel opened at its kept 640px: the library dropped the sidebar to its 62px rail.
  const squeezed = { width: 1100, sidebar: 62, panel: 640, rail: false, forced: false }
  it('gives the room back from the panel, so the sidebar keeps its kept width', () => {
    expect(fitWidths(squeezed, kept)).toEqual({ sidebar: 252, panel: 468 })
  })
  it('leaves the split alone with no open panel, the sidebar at its rail or the panel at full screen', () => {
    expect(fitWidths({ ...squeezed, panel: null }, kept)).toBeNull()
    expect(fitWidths({ ...squeezed, rail: true }, kept)).toBeNull()
    expect(fitWidths({ ...squeezed, forced: true }, kept)).toBeNull()
  })
  it('leaves a window too narrow for the split alone, where the chat could not keep its least', () => {
    const least = SIDEBAR_WIDTH.min + CHAT_MIN_WIDTH + SIDE_PANEL_WIDTH.min
    expect(fitWidths({ ...squeezed, width: least - 1 }, kept)).toBeNull()
    expect(fitWidths({ ...squeezed, width: least }, kept)).toEqual({ sidebar: SIDEBAR_WIDTH.min, panel: SIDE_PANEL_WIDTH.min })
  })
  it('widens a narrowed panel back toward its kept width as the window widens', () => {
    expect(fitWidths({ width: 1440, sidebar: 252, panel: 468, rail: false, forced: false }, kept)).toEqual({ sidebar: 252, panel: 640 })
  })
  it('changes nothing when the split already shows the widths, within a pixel of rounding', () => {
    expect(fitWidths({ width: 1440, sidebar: 252, panel: 640, rail: false, forced: false }, kept)).toBeNull()
    expect(fitWidths({ width: 1100, sidebar: 253, panel: 467, rail: false, forced: false }, kept)).toBeNull()
  })

  test.prop([
    fc.integer({ min: 0, max: 3000 }),
    fc.integer({ min: 0, max: 3000 }),
    fc.option(fc.integer({ min: 0, max: 3000 })),
    fc.boolean(),
    fc.boolean(),
    fc.integer({ min: SIDEBAR_WIDTH.min, max: SIDEBAR_WIDTH.max }),
    fc.integer({ min: SIDE_PANEL_WIDTH.min, max: SIDE_PANEL_WIDTH.max }),
  ])('a fit always keeps the chat at its least and every pane at its own, and applying it asks for no other', (width, sidebar, panel, rail, forced, ks, kp) => {
    const got = fitWidths({ width, sidebar, panel, rail, forced }, { sidebar: ks, panel: kp })
    if (got === null) return
    expect(panel !== null && !rail && !forced && splitFits(width, false)).toBe(true)
    expect(width - got.sidebar - got.panel).toBeGreaterThanOrEqual(CHAT_MIN_WIDTH)
    expect(got.sidebar).toBeGreaterThanOrEqual(SIDEBAR_WIDTH.min)
    expect(got.panel).toBeGreaterThanOrEqual(SIDE_PANEL_WIDTH.min)
    expect(fitWidths({ width, sidebar: got.sidebar, panel: got.panel, rail, forced }, { sidebar: ks, panel: kp })).toBeNull()
  })
})
