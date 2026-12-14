// The run frames' clock (frame-clock.ts). Ways it could break: a replayed frame's age taken for the clocks' gap; a gap
// read before any frame arrived passed off as zero.
import { describe, expect, test } from 'vitest'
import { frameClock } from './frame-clock'

describe('frameClock', () => {
  test('the least gap seen is the clocks\' gap: a replayed frame, older, never widens it', () => {
    const c = frameClock()
    c.arrived(1_000, 50_000)
    expect(c.at(50_000)).toBe(1_000)
    c.arrived(45_000, 50_100)
    expect(c.at(50_100)).toBe(45_000)
    c.arrived(2_000, 51_000)
    expect(c.at(51_000)).toBe(45_900)
  })
  test('a browser clock behind the server\'s reads as a negative gap', () => {
    const c = frameClock()
    c.arrived(100_000, 70_000)
    expect(c.at(75_000)).toBe(105_000)
  })
  test('throws before any frame arrived', () => {
    expect(() => frameClock().at(1)).toThrow(/no run frame/)
  })
})
