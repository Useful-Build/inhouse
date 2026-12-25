// The startup logo's motion: it has to start from nothing, end as exactly the mark it is swapped for (or the swap shows as
// a jump), and leave the loading screen's middle for the sidebar's own mark.
import { describe, expect, it } from 'vitest'
import { DOCK_MS, DRAW_MS, OPTICAL_SHIFT, START_SIZE, dock, drawFrame } from './handoff-motion'

describe('the drawing', () => {
  it('starts with nothing on screen: a dot of no size, low on the arm, in the brand color', () => {
    const f = drawFrame(0)
    expect(f.dot).toEqual({ x: 6.5, y: 27, r: 0 })
    expect(f.signal).toBe(1)
    expect(f.foot).toEqual({ drop: 9, opacity: 0 })
    expect(f.trail.every(d => d.opacity === 0)).toBe(true)
    expect(f.ring.opacity).toBe(0)
    // The arm's furthest corner from the cut line is its foot at 2, 30.
    expect(f.cut).toBeGreaterThan(30 - 2)
  })

  it.each([DRAW_MS, DRAW_MS + 5000])('is the finished mark at %d ms', t => {
    const f = drawFrame(t)
    expect(f.dot.x).toBeCloseTo(6, 9)
    expect(f.dot.y).toBeCloseTo(6, 9)
    expect(f.dot.r).toBe(4)
    expect(f.signal).toBe(0)
    expect(f.foot).toEqual({ drop: 0, opacity: 1 })
    expect(f.trail.every(d => d.opacity === 0)).toBe(true)
    expect(f.ring.opacity).toBe(0)
    // Past the arm's tip at 27, 3: none of it is cut.
    expect(f.cut).toBeLessThan(3 - 27)
  })
})

describe('the way to the sidebar', () => {
  const view = { width: 1440, height: 900 }
  const target = { left: 21, top: 18, width: 22, height: 22 }

  it('starts where the loading screen drew the logo, at its size', () => {
    expect(dock(0, view, target)).toEqual({ x: 720 + OPTICAL_SHIFT, y: 450, size: START_SIZE })
  })

  it.each([DOCK_MS, DOCK_MS + 5000])('is on the mark, at the mark\'s size, at %d ms', t => {
    expect(dock(t, view, target)).toEqual({ x: 32, y: 29, size: 22 })
  })
})
