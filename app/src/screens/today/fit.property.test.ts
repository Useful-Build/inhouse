// Today's ring fit. Ways it could fail, written first:
//  - the scale leaves the readable range [min, 1];
//  - a window with room to spare still shrinks the ring;
//  - making the window shorter makes the ring bigger, or the scale jumps instead of following the room.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { fitScale, TODAY_SCALE_MIN } from './fit'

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
