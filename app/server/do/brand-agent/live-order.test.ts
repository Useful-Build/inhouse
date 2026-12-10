// The live frames' order against the stored events (live-order.ts), alone. Ways it can fail, written down first: a frame
// goes before the stored event the runner made before it, or after one it made after it; a waiting frame lets a later
// one pass it; a turn's held frames outlive its end, grow past the cap, or come out for another turn.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { LiveWireFrame } from '../../../shared/protocol/index.ts'
import { LIVE_HOLD_MAX_CHARS, LiveOrder } from './live-order.ts'

const f = (after: number, text = 'x'): LiveWireFrame => ({ kind: 'text', block: 0, offset: 0, text, after })

describe('LiveOrder', () => {
  test('a frame made after the last stored event in goes now; a later one waits for its event; an earlier one is dropped', () => {
    const o = new LiveOrder()
    expect(o.offer('t1', 3, [f(2, 'old'), f(3, 'now'), f(5, 'later'), f(3, 'behind')])).toEqual([f(3, 'now')])
    expect(o.holds('t1')).toBe(true)
    expect(o.stored('t1', 4)).toEqual([])
    // Event 5 is in: what the runner made after it goes; what it made before it and still waits is overtaken.
    expect(o.stored('t1', 5)).toEqual([f(5, 'later')])
    expect(o.holds('t1')).toBe(false)
    expect(o.stored('t2', 5)).toEqual([])
  })

  test("the turn's end drops what waits; the hold has a cap", () => {
    const o = new LiveOrder()
    o.offer('t1', 0, [f(1)])
    o.end('t1')
    expect(o.stored('t1', 1)).toEqual([])
    const big = 'y'.repeat(2000)
    o.offer('t1', 0, Array.from({ length: 40 }, () => f(1, big)))
    expect(o.stored('t1', 1).length).toBe(Math.floor(LIVE_HOLD_MAX_CHARS / 2000))
  })

  // The runner's order: stored events 0..n and live frames between them, each frame stamped with the stored event before
  // it. Whatever order the two lanes arrive in, a socket sees each frame right after its stored event, or not at all.
  test.prop([fc.array(fc.nat({ max: 6 }), { minLength: 1, maxLength: 30 }).map(a => [...a].sort((x, y) => x - y)), fc.array(fc.boolean(), { minLength: 30, maxLength: 30 })])(
    'whatever the lanes race, frames come out right after their stored event, in order, never before it',
    (afters, liveFirst) => {
      const o = new LiveOrder()
      const frames = afters.map((after, i) => f(after, `w${i}`))
      const seen: string[] = []
      let stored = -1
      let next = 0
      const storeUpTo = (seq: number) => {
        while (stored < seq) {
          stored++
          seen.push(`s${stored}`)
          for (const x of o.stored('t', stored)) seen.push(x.kind === 'text' ? x.text : '')
        }
      }
      for (let i = 0; next < frames.length; i++) {
        // The stored lane may run ahead of the live one, or behind it.
        if (liveFirst[i % liveFirst.length] || stored >= 6) {
          for (const x of o.offer('t', stored, [frames[next]!])) seen.push(x.kind === 'text' ? x.text : '')
          next++
        } else storeUpTo(stored + 1)
      }
      storeUpTo(6)
      // Every frame that came out is right after its own stored event or after an earlier frame of the same one.
      let lastStored = -1
      let lastFrame = -1
      for (const s of seen) {
        if (s.startsWith('s')) { lastStored = Number(s.slice(1)); continue }
        const i = Number(s.slice(1))
        expect(frames[i]!.after).toBe(lastStored)
        expect(i).toBeGreaterThan(lastFrame)
        lastFrame = i
      }
    },
  )
})
