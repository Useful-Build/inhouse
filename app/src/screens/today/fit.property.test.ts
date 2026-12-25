// Today's ring fit. Ways it could fail, written first:
//  - the scale leaves the readable range [min, 1];
//  - a window with room to spare still shrinks the ring;
//  - making the window shorter makes the ring bigger, or the scale jumps instead of following the room;
//  - the open ring's margin hides more overhang than its lift carries up, so a long draft cuts the actions with no scroll;
//  - a plain open's few pixels pin the middle's scroll, or the lift in index.css drifts from the fit's number.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet beside it.
import { readFileSync } from 'node:fs'
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { fitScale, LIFT_ROOM, openFit, settledAvail, TODAY_SCALE_MIN } from './fit'

const params = { numRuns: runs('default') }
const room = fc.record({
  avail: fc.double({ min: 0, max: 3000, noNaN: true }),
  fixed: fc.double({ min: 0, max: 800, noNaN: true }),
  scalable: fc.double({ min: 1, max: 2400, noNaN: true }),
  min: fc.double({ min: 0.5, max: 0.95, noNaN: true }),
})

describe('fitScale', () => {
  test.prop([room], params)('stays within the floor and 1, fits whole when there is room, and flags a scroll only below the floor', ({ avail, fixed, scalable, min }) => {
    const natural = fixed + scalable
    const { scale, scroll } = fitScale({ avail, natural, fixed, min })
    expect(scale).toBeGreaterThanOrEqual(min)
    expect(scale).toBeLessThanOrEqual(1)
    if (avail >= natural) {
      expect(scale).toBe(1)
      expect(scroll).toBe(false)
    }
    expect(scroll).toBe(avail < fixed + scalable * min)
  })

  test.prop([room, fc.double({ min: 0, max: 1, noNaN: true })], params)('never rises as the room shrinks', ({ avail, fixed, scalable, min }, shrink) => {
    const natural = fixed + scalable
    const before = fitScale({ avail, natural, fixed, min })
    const after = fitScale({ avail: avail * shrink, natural, fixed, min })
    expect(after.scale).toBeLessThanOrEqual(before.scale)
    if (shrink <= 1) expect(after.scroll === true || before.scroll === false).toBe(true)
  })

  test('the default floor holds and scrolls at 1280 x 620-like room, and 1 fits 1440 x 900-like room', () => {
    expect(fitScale({ avail: 576, natural: 576, fixed: 70 })).toEqual({ scale: 1, scroll: false })
    expect(fitScale({ avail: 388, natural: 576, fixed: 70 })).toEqual({ scale: TODAY_SCALE_MIN, scroll: true })
    expect(fitScale({ avail: 550, natural: 576, fixed: 70 }).scale).toBeCloseTo((550 - 70) / (576 - 70))
  })
})

describe('settledAvail', () => {
  test('takes the header, dock padding and the composer target off the frame, ignoring a mid-morph live height', () => {
    expect(settledAvail(892, 175, 2, 22, 110)).toBe(583)
    expect(settledAvail(892, 175, 2, 22, 56)).toBe(637)
  })
})

describe('openFit', () => {
  const sizes = fc.record({
    laid: fc.double({ min: 0, max: 3000, noNaN: true }),
    avail: fc.double({ min: 0, max: 3000, noNaN: true }),
    composing: fc.boolean(),
  })

  test.prop([sizes], params)('gives back only an open overhang, at most the lift, and pins only what still overflows', ({ laid, avail, composing }) => {
    const { room, pin } = openFit(laid, avail, composing)
    expect(room).toBeGreaterThanOrEqual(0)
    expect(room).toBeLessThanOrEqual(LIFT_ROOM)
    if (!composing || laid <= avail) {
      expect(room).toBe(0)
      expect(pin).toBe(false)
    }
    // An overhang the lift absorbs never moves the scroll; a taller one is left to scroll and pinned to its end.
    if (composing && laid - avail <= LIFT_ROOM) expect(pin).toBe(false)
    if (composing && laid - avail > LIFT_ROOM + 0.5) expect(pin).toBe(true)
  })

  test('absorbs the open floor\'s few pixels without a pin, and a grown composer\'s overhang scrolls to its end', () => {
    expect(openFit(512, 506, true)).toEqual({ room: 6, pin: false })
    expect(openFit(512, 498, true)).toEqual({ room: LIFT_ROOM, pin: false })
    expect(openFit(512, 372, true)).toEqual({ room: LIFT_ROOM, pin: true })
    expect(openFit(512, 372, false)).toEqual({ room: 0, pin: false })
  })

  test('LIFT_ROOM is the open ring\'s lift in index.css', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')
    expect(css).toContain(`.today-lift-ring { --today-lift-request: -${LIFT_ROOM}px; }`)
  })
})
