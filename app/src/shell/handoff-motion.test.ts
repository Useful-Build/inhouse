// The startup logo's motion: it has to start from nothing, end as exactly the mark it is swapped for (or the swap shows as
// a jump), and leave the loading screen's middle for the sidebar's own mark.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the mark's file.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DOCK_MS, DRAW_MS, START_SIZE, dock, drawFrame } from './handoff-motion'
import { MARK } from './mark-shapes'

describe('the drawing', () => {
  it('starts with nothing on screen: the tile unseen and small, the house under it, the blinds shut', () => {
    const f = drawFrame(0)
    expect(f.tile).toEqual({ scale: .8, opacity: 0 })
    // The house's top is 12 units down the tile's 100.
    expect(f.house.drop).toBeGreaterThanOrEqual(100 - 12)
    expect(f.windows).toBe(0)
    expect(f.glint).toBe(0)
  })

  it.each([DRAW_MS, DRAW_MS + 5000])('is the finished mark at %d ms', t => {
    expect(drawFrame(t)).toEqual({ tile: { scale: 1, opacity: 1 }, house: { drop: 0 }, windows: 1, glint: 1 })
  })
})

describe('the way to the sidebar', () => {
  const view = { width: 1440, height: 900 }
  const target = { left: 19, top: 16, width: 26, height: 26 }

  it('starts where the loading screen drew the logo, at its size', () => {
    expect(dock(0, view, target)).toEqual({ x: 720, y: 450, size: START_SIZE })
  })

  it.each([DOCK_MS, DOCK_MS + 5000])('is on the mark, at the mark\'s size, at %d ms', t => {
    expect(dock(t, view, target)).toEqual({ x: 32, y: 29, size: 26 })
  })

  it('lands on a file with the same tile, house and windows', () => {
    const file = readFileSync(new URL('../../public/mark.svg', import.meta.url), 'utf8')
    for (const shape of [`rx="${MARK.tileRadius}"`, `transform="${MARK.place}"`, `d="${MARK.house}"`, `d="${MARK.windows}"`]) expect(file).toContain(shape)
  })
})
