// The count of a person's signals (`spendSignal`) on real SQLite, over any gaps between signals and any people. Ways it
// could fail, written first:
// - a person gets more than the burst at once, or more than one per 30 s after it, however the signals fall;
// - a signal refused spends one, or keeps the next from coming back;
// - one person's signals spend another's;
// - a row left by the count before this one (the last signal's time) refuses for longer than its 30 s;
// - the rows of people who went away stay;
// - a clock that steps back refuses until it catches up.
// The truth is a bucket the test keeps itself: whole at 4 signals, one back per 30 s, never read from the module.
import { fc } from '@fast-check/vitest'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createPrestartTables, spendSignal } from './prestart-hold.ts'

const T0 = 4_102_444_800_000
const BURST = 4
const EVERY = 30_000

let objects = 0
const inObject = (fn: (sql: SqlStorage) => Promise<void>) =>
  runInDurableObject(env.BRAND_AGENT.getByName(`prestart-hold-${++objects}`), (_i, s) => fn(s.storage.sql))
const fresh = (sql: SqlStorage) => {
  createPrestartTables(sql)
  sql.exec('DELETE FROM prestart_people')
}

// Mostly quick, so a history often runs a person's burst out; the rest sit on the edges of the refill and past it.
const gap = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(0, 1, 500) },
  { weight: 2, arbitrary: fc.constantFrom(EVERY - 1, EVERY, EVERY + 1, BURST * EVERY) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 3 * EVERY }) },
)

describe("a person's signals", () => {
  it('any gaps, any people: counted exactly as a bucket of 4 that gets one back per 30 s, each person their own', () => inObject(async sql => {
    fc.assert(fc.property(fc.array(fc.record({ who: fc.constantFrom('m_one', 'm_two', 'm_three'), gap }), { minLength: 1, maxLength: 40 }), signals => {
      fresh(sql)
      let now = T0
      const buckets = new Map<string, { left: number; at: number }>()
      const taken = new Map<string, number[]>()
      for (const s of signals) {
        now += s.gap
        // In ms of refill, so nothing is rounded: a signal costs EVERY, the bucket holds BURST of them.
        const b = buckets.get(s.who) ?? { left: BURST * EVERY, at: now }
        const left = Math.min(BURST * EVERY, b.left + (now - b.at))
        const counts = left >= EVERY
        buckets.set(s.who, { left: counts ? left - EVERY : left, at: now })
        expect(spendSignal(sql, s.who, now)).toBe(counts)
        if (counts) taken.set(s.who, [...(taken.get(s.who) ?? []), now])
      }
      // The hard cap, said without the bucket: any stretch of time holds at most the burst and one more per 30 s of it.
      for (const times of taken.values()) {
        for (let i = 0; i < times.length; i++) for (let j = i; j < times.length; j++) {
          expect(j - i + 1).toBeLessThanOrEqual(BURST + Math.floor((times[j]! - times[i]!) / EVERY))
        }
      }
    }), { numRuns: 300 })
  }))

  it("a row from the count before (the last signal's time) refuses for no longer than its 30 s", () => inObject(async sql => {
    fresh(sql)
    sql.exec("INSERT INTO prestart_people (member_id, at_ms) VALUES ('m_old', ?)", T0)
    expect(spendSignal(sql, 'm_old', T0 + EVERY - 1)).toBe(false)
    expect(spendSignal(sql, 'm_old', T0 + EVERY)).toBe(true)
  }))

  it('a clock that steps back gives the whole burst, counted from there', () => inObject(async sql => {
    fresh(sql)
    for (let i = 0; i < BURST; i++) spendSignal(sql, 'm_back', T0)
    const then = T0 - 60 * 60_000
    expect(Array.from({ length: BURST + 1 }, () => spendSignal(sql, 'm_back', then))).toEqual([true, true, true, true, false])
    expect(spendSignal(sql, 'm_back', then + EVERY)).toBe(true)
  }))

  it('a person whose signals are all back leaves no row behind', () => inObject(async sql => {
    fresh(sql)
    spendSignal(sql, 'm_gone', T0)
    spendSignal(sql, 'm_here', T0 + BURST * EVERY)
    expect(sql.exec('SELECT member_id FROM prestart_people').toArray().map(r => r.member_id)).toEqual(['m_here'])
  }))
})
