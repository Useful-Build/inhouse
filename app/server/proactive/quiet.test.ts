// Quiet hours (Stage 1 M5-S, N55). Ways it can fail, written down first:
//  1. a window judged in UTC (or any zone but the brand's);
//  2. a wrapped window (`from > to`) read as empty, or as its complement;
//  3. equal values read as all day;
//  4. DST: a boundary in a spring-forward gap never taking effect, or a fall-back hour quiet only once;
//  5. a zone the runtime doesn't know read as some default instead of `tz_invalid`.
// DST days, 2026: America/New_York springs forward on March 8 (02:00 to 03:00) and falls back on November 1 (02:00 to
// 01:00); Europe/London on March 29 (01:00 to 02:00) and October 25 (02:00 to 01:00).
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { inWindow, minutesOf, quietAt } from './quiet.ts'

const RUNS = Number(import.meta.env.VITE_PROP_RUNS) || 300
const NY = 'America/New_York'
const LON = 'Europe/London'
const at = (iso: string) => Date.parse(iso)
const hhmm = fc.tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })).map(([h, m]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`)

describe('the window on wall time (failures 2, 3)', () => {
  it('20:00 to 07:00 wraps midnight: quiet from 20:00 up to, not including, 07:00', () => {
    const q = (t: string) => inWindow(t, '20:00', '07:00')
    expect(['20:00', '23:59', '00:00', '03:15', '06:59'].map(q)).toEqual([true, true, true, true, true])
    expect(['07:00', '12:00', '19:59'].map(q)).toEqual([false, false, false])
  })

  it('09:00 to 17:00 does not wrap; equal values are no window at all', () => {
    expect(['09:00', '16:59'].map(t => inWindow(t, '09:00', '17:00'))).toEqual([true, true])
    expect(['08:59', '17:00', '23:00'].map(t => inWindow(t, '09:00', '17:00'))).toEqual([false, false, false])
    expect(['00:00', '08:00', '23:59'].map(t => inWindow(t, '08:00', '08:00'))).toEqual([false, false, false])
  })

  it('property: a window and its reverse split the day exactly (wrapped or not), and equal values are never quiet', () => {
    fc.assert(fc.property(hhmm, hhmm, hhmm, (t, f, e) => {
      if (f === e) expect(inWindow(t, f, e)).toBe(false)
      else expect(inWindow(t, f, e)).toBe(!inWindow(t, e, f))
      // Its own start is in it; its end is not.
      if (f !== e) {
        expect(inWindow(f, f, e)).toBe(true)
        expect(inWindow(e, f, e)).toBe(false)
      }
    }), { numRuns: RUNS })
  })

  it('refuses a time that is not HH:MM', () => {
    for (const bad of ['7:00', '24:00', '12:60', '', '12:00:00']) expect(() => minutesOf(bad), bad).toThrow()
  })
})

describe('in the brand\'s zone, not UTC (failure 1)', () => {
  it('19:30 in New York (23:30 UTC) is not quiet for 20:00 to 07:00; 21:00 there (01:00 UTC) is', () => {
    expect(quietAt({ nowMs: at('2026-06-01T23:30:00Z'), zone: NY, from: '20:00', to: '07:00' })).toEqual({ quiet: false, local: '19:30' })
    expect(quietAt({ nowMs: at('2026-06-02T01:00:00Z'), zone: NY, from: '20:00', to: '07:00' })).toEqual({ quiet: true, local: '21:00' })
    // The same instant is quiet in London (00:30 there).
    expect(quietAt({ nowMs: at('2026-06-01T23:30:00Z'), zone: LON, from: '20:00', to: '07:00' })).toEqual({ quiet: true, local: '00:30' })
  })
})

describe('DST in two zones (failure 4)', () => {
  it('New York springs forward: a boundary in the skipped hour takes effect at 03:00', () => {
    const q = (iso: string, from: string, to: string) => quietAt({ nowMs: at(iso), zone: NY, from, to })
    // 01:59 EST, then 03:00 EDT one minute later.
    expect(q('2026-03-08T06:59:00Z', '02:30', '05:00')).toEqual({ quiet: false, local: '01:59' })
    expect(q('2026-03-08T07:00:00Z', '02:30', '05:00')).toEqual({ quiet: true, local: '03:00' })
    // A window ending in the gap ends at 03:00.
    expect(q('2026-03-08T06:59:00Z', '20:00', '02:30')).toEqual({ quiet: true, local: '01:59' })
    expect(q('2026-03-08T07:00:00Z', '20:00', '02:30')).toEqual({ quiet: false, local: '03:00' })
  })

  it('New York falls back: 01:00 to 01:30 is quiet in both passes of that hour', () => {
    const q = (iso: string) => quietAt({ nowMs: at(iso), zone: NY, from: '01:00', to: '01:30' })
    expect(q('2026-11-01T05:15:00Z')).toEqual({ quiet: true, local: '01:15' }) // EDT
    expect(q('2026-11-01T05:45:00Z')).toEqual({ quiet: false, local: '01:45' }) // EDT
    expect(q('2026-11-01T06:15:00Z')).toEqual({ quiet: true, local: '01:15' }) // EST, the second time
    expect(q('2026-11-01T06:45:00Z')).toEqual({ quiet: false, local: '01:45' })
  })

  it('London springs forward: a window starting in the skipped hour starts at 02:00 BST', () => {
    const q = (iso: string) => quietAt({ nowMs: at(iso), zone: LON, from: '01:30', to: '06:00' })
    expect(q('2026-03-29T00:59:00Z')).toEqual({ quiet: false, local: '00:59' }) // GMT
    expect(q('2026-03-29T01:00:00Z')).toEqual({ quiet: true, local: '02:00' }) // BST
    expect(q('2026-03-29T05:00:00Z')).toEqual({ quiet: false, local: '06:00' })
  })

  it('London falls back: 22:00 to 01:30 is quiet again when 01:00 comes round a second time', () => {
    const q = (iso: string) => quietAt({ nowMs: at(iso), zone: LON, from: '22:00', to: '01:30' })
    expect(q('2026-10-25T00:15:00Z')).toEqual({ quiet: true, local: '01:15' }) // BST
    expect(q('2026-10-25T00:45:00Z')).toEqual({ quiet: false, local: '01:45' }) // BST, past the end
    expect(q('2026-10-25T01:15:00Z')).toEqual({ quiet: true, local: '01:15' }) // GMT, the second time
    expect(q('2026-10-25T01:45:00Z')).toEqual({ quiet: false, local: '01:45' })
  })
})

describe('a zone the runtime does not know (failure 5)', () => {
  it('answers tz_invalid, never a default zone\'s answer', () => {
    expect(quietAt({ nowMs: at('2026-06-01T12:00:00Z'), zone: 'Mars/Olympus_Mons', from: '20:00', to: '07:00' })).toEqual({ tzInvalid: 'Mars/Olympus_Mons' })
  })
})
