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
  test('a browser clock corrected mid-session moves the gap with it', () => {
    let mono = 0
    const c = frameClock(() => mono)
    // The browser starts 10 s ahead of the server.
    c.arrived(1_000, 11_000)
    expect(c.at(11_000)).toBe(1_000)
    // Two seconds on, the browser's clock is corrected 5 minutes forward.
    mono += 2_000
    c.arrived(3_000, 313_000)
    expect(c.at(313_000)).toBe(3_000)
    // Another live frame keeps the corrected gap.
    mono += 1_000
    c.arrived(4_000, 314_000)
    expect(c.at(314_000)).toBe(4_000)
  })
  test('a browser clock corrected backward mid-session moves the gap with it too', () => {
    let mono = 0
    const c = frameClock(() => mono)
    c.arrived(1_000, 11_000)
    mono += 5_000
    c.arrived(6_000, 11_000)
    expect(c.at(11_000)).toBe(6_000)
  })
  test('a replayed frame after sleep does not widen the gap', () => {
    for (const wakeMono of [0, 100, 5_000, 36_000]) {
      let mono = 0
      const c = frameClock(() => mono)
      // The browser starts 10 s ahead of the server.
      c.arrived(1_000, 11_000)
      // The computer sleeps 5 minutes (monotonic clock paused, then up to 36 s awake before reconnect),
      // and a replayed frame from 4 s into the sleep arrives.
      mono += wakeMono
      c.arrived(5_000, 311_000 + wakeMono)
      expect(c.at(311_000 + wakeMono)).toBe(301_000 + wakeMono)
      // The next live frame keeps the original gap.
      mono += 1_000
      c.arrived(302_000 + wakeMono, 312_000 + wakeMono)
      expect(c.at(312_000 + wakeMono)).toBe(302_000 + wakeMono)
    }
  })
  test('a forward browser clock correction after a late frame still moves the gap', () => {
    let mono = 0
    const c = frameClock(() => mono)
    c.arrived(500, 10_500)
    // Previous frame arrives 400 ms late.
    mono = 900
    c.arrived(1_000, 11_400)
    // Browser clock then jumps 5 minutes forward while awake.
    mono = 2_500
    c.arrived(3_000, 313_000)
    expect(c.at(313_000)).toBe(3_000)
  })
  test('a backward step cancels an unconfirmed forward step before moving the gap', () => {
    let mono = 0
    const c = frameClock(() => mono)
    c.arrived(1_000, 11_000)
    // Forward step held until confirmed.
    c.arrived(5_000, 311_000)
    // Equal backward swing before a live frame confirms it.
    mono = 11_000
    c.arrived(12_000, 22_000)
    expect(c.at(22_000)).toBe(12_000)
  })
  test('a replayed frame older than the newest seen moves nothing', () => {
    const c = frameClock(() => 0)
    c.arrived(1_000, 5_000)
    c.arrived(2_000, 6_000)
    c.arrived(1_500, 99_000)
    expect(c.at(6_000)).toBe(2_000)
  })
  test('throws before any frame arrived', () => {
    const c = frameClock(() => 0)
    expect(c.known()).toBe(false)
    expect(() => c.at(1)).toThrow(/no run frame/)
    c.arrived(1_000, 5_000)
    expect(c.known()).toBe(true)
  })
})
