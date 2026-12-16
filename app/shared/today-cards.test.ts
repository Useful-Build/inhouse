// A Today card's band, clock note and facts row, derived in code. Ways they could fail, written first:
//  1. a red card isn't now, or an amber card lands in the wrong band (Stock is the week, Orders and Money today);
//  2. the clock note says a day too many or too few at a day's edge, says "1 days", goes back in time as the clock moves
//     on, or makes up a phrase with no start or a start after now;
//  3. the facts row holds more than 3 facts, or a row out of order, or an empty row when there was nothing found;
//  4. a problem kind has no rule, receipt label or short name, or one with an em dash (the copy rules).
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { AREAS, PROBLEM_KEYS, PROBLEM_KINDS, SEVERITIES } from './contract/today.ts'
import { ProblemSchema } from './contract/problem.ts'
import { bandOf, citedFound, dueOf, factsOf, foundView, sourceRef } from './today-cards.ts'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-14T15:00:00Z')

describe('bandOf (failure 1)', () => {
  it('red is now whatever the area; amber Stock is the week, amber Orders and Money today', () => {
    for (const area of AREAS) expect(bandOf({ sev: '#b23c22', area })).toBe('now')
    expect([bandOf({ sev: '#b97a14', area: 'Stock' }), bandOf({ sev: '#b97a14', area: 'Orders' }), bandOf({ sev: '#b97a14', area: 'Money' })]).toEqual(['week', 'today', 'today'])
  })
  it("every kind's severities give the bands the kinds table implies", () => {
    for (const k of PROBLEM_KEYS) {
      for (const sev of PROBLEM_KINDS[k].sevs) expect(bandOf({ sev, area: PROBLEM_KINDS[k].area })).toBe(sev === SEVERITIES[1] ? 'now' : PROBLEM_KINDS[k].area === 'Stock' ? 'week' : 'today')
    }
  })
})

describe('dueOf (failure 2)', () => {
  it('reads whole days elapsed, at the edges of a day', () => {
    expect(dueOf('waiting', NOW, NOW)).toBe('Waiting under a day')
    expect(dueOf('waiting', NOW - DAY + 1, NOW)).toBe('Waiting under a day')
    expect(dueOf('waiting', NOW - DAY, NOW)).toBe('Waiting 1 day')
    expect(dueOf('waiting', NOW - 5 * DAY - 1, NOW)).toBe('Waiting 5 days')
    expect(dueOf('started', NOW - 1000, NOW)).toBe('Started under a day ago')
    expect(dueOf('started', NOW - DAY, NOW)).toBe('Started 1 day ago')
    expect(dueOf('started', NOW - 2 * DAY, NOW)).toBe('Started 2 days ago')
  })
  it('says nothing with no start, or a start after now', () => {
    expect(dueOf('waiting', null, NOW)).toBeNull()
    expect(dueOf('started', NOW + 1, NOW)).toBeNull()
  })
  prop.prop([fc.constantFrom('waiting' as const, 'started' as const), fc.integer({ min: 0, max: 400 * DAY }), fc.integer({ min: 0, max: 30 * DAY })])(
    'the number is the whole days elapsed, never goes down as time passes, and the phrase is one of the two shapes',
    (style, ago, later) => {
      const since = NOW - ago
      const days = (s: string | null) => (s === null ? -1 : /under a day/.test(s) ? 0 : Number(/(\d+) days?/.exec(s)![1]))
      const now = dueOf(style, since, NOW)
      expect(days(now)).toBe(Math.floor(ago / DAY))
      expect(days(dueOf(style, since, NOW + later))).toBeGreaterThanOrEqual(days(now))
      expect(now).toMatch(style === 'waiting' ? /^Waiting (under a day|1 day|([2-9]|\d{2,}) days)$/ : /^Started (under a day|1 day|([2-9]|\d{2,}) days) ago$/)
    },
  )
})

describe('factsOf (failure 3)', () => {
  prop.prop([fc.array(fc.tuple(fc.string({ maxLength: 20 }), fc.string({ maxLength: 20 })), { maxLength: 6 })])(
    'the first 3 found rows in order, as facts the Problem schema takes; nothing found is no facts',
    found => {
      const facts = factsOf(found)
      if (found.length === 0) {
        expect(facts).toBeUndefined()
        return
      }
      expect(facts).toEqual(found.slice(0, 3).map(([label, value]) => ({ label, value, note: '' })))
      expect(ProblemSchema.shape.facts.safeParse(facts).success).toBe(true)
    },
  )
})

describe('a card back (failure 5)', () => {
  it('legacy prose pieces read as one sentence; real found pairs keep their non-empty rows, cross-tool ones too', () => {
    const sources = [{ n: '1' }, { n: '2' }]
    const legacy: [string, string][] = [['PO-1187 was due on Nov 10', '1'], [". Kestrel hasn't sent a notice", '2'], ['.', '']]
    expect(citedFound(legacy, sources)).toBe(true)
    expect(foundView(legacy, sources)).toEqual({ text: "PO-1187 was due on Nov 10. Kestrel hasn't sent a notice." })
    const rows: [string, string][] = [['Opened', 'Dec 2'], ['Reply due', 'Dec 16'], ['Carrier status', 'Delivered'], ['5 more', '$716.44'], ['empty', '']]
    expect(citedFound(rows, [{ n: '#1042' }])).toBe(false)
    expect(foundView(rows, [{ n: '#1042' }])).toEqual({ rows: rows.slice(0, 4) })
  })
  it('a legacy citation index stays hidden while a real all-digit record id reads whole', () => {
    expect(sourceRef({ n: '1', text: 'Open ticket' }, 0, 'Gorgias · Support', false)).toBeNull()
    expect(sourceRef({ n: '4821', text: 'Open ticket' }, 0, 'Gorgias · Support', false)).toBe('4821')
    expect(sourceRef({ n: '#1042', text: 'Placed 9 days ago' }, 0, 'Shopify · Orders', false)).toBe('#1042')
    // One the label or text already names isn't repeated; a numeric citation of prose stays hidden at any position.
    expect(sourceRef({ n: '4821', text: 'Ticket 4821' }, 0, 'Gorgias · Support', false)).toBeNull()
    expect(sourceRef({ n: '4821', text: 'Open ticket' }, 0, 'Gorgias 4821 · Support', false)).toBeNull()
    expect(sourceRef({ n: '2', text: 'Open ticket' }, 1, 'Gorgias · Support', true)).toBeNull()
  })
})

describe('the kinds table (failure 4)', () => {
  it('gives every kind a rule, a receipt label and a short name, in plain words', () => {
    for (const k of PROBLEM_KEYS) {
      const { rule, label, name } = PROBLEM_KINDS[k]
      for (const text of [rule, label, name]) {
        expect(text.trim().length, k).toBeGreaterThan(0)
        expect(text, k).not.toMatch(/—|–/)
      }
      expect(rule, k).toMatch(/^[a-z].*\.$/)
    }
    expect(new Set(PROBLEM_KEYS.map(k => PROBLEM_KINDS[k].label)).size).toBe(PROBLEM_KEYS.length)
  })
})
