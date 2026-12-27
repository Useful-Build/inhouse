// A Today card's band, clock note and facts row, derived in code. Ways they could fail, written first:
//  1. a red card isn't now, or an amber card lands in the wrong band (Stock is the week, Orders and Money today);
//  2. the clock note says a day too many or too few at a day's edge, says "1 days", goes back in time as the clock moves
//     on, or makes up a phrase with no start or a start after now;
//  3. the facts row holds more than 3 facts, or a row out of order, or an empty row when there was nothing found;
//  6. a card leads with a placeholder, a number its kind's rule can't give, a wrong plural, or words that aren't the kind's;
//  4. a problem kind has no rule, receipt label or short name, or one with an em dash (the copy rules).
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { AREAS, KIND_KEYS, PROBLEM_KEYS, PROBLEM_KINDS, SEVERITIES } from './contract/today.ts'
import { ProblemSchema } from './contract/problem.ts'
import type { Reorder } from './contract/reorder.ts'
import { bandOf, citedFound, dueOf, factsOf, foundView, sourceRef } from './today-cards.ts'
import { headlineOf } from './today-headline.ts'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-14T15:00:00Z')

describe('bandOf (failure 1)', () => {
  it('red is now whatever the area; amber Stock is the week, amber Orders and Money today', () => {
    for (const area of AREAS) expect(bandOf({ sev: '#b23c22', area })).toBe('now')
    // An order whose day has come can't wait for the week; one with no delivery time has no such day.
    const due = (orderBy: string | null) => bandOf({ sev: '#b97a14', area: 'Stock', reorder: { lines: [{ orderBy }] } as Reorder })
    expect([due('2026-12-14'), due(null)]).toEqual(['today', 'week'])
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

describe('headlineOf (failure 6)', () => {
  const anyNumber = fc.oneof(fc.integer({ min: -120, max: 120 }), fc.double(), fc.integer(), fc.constantFrom(null, undefined))
  prop.prop([fc.constantFrom(...KIND_KEYS), anyNumber], { numRuns: 2000 })('any kind and any number: the kind\'s own words with the right plural, or no headline', (key, number) => {
    const kind = PROBLEM_KINDS[key].headline
    const h = headlineOf(key, number)
    // Missing means one thing only: an item from before the check gave numbers.
    expect(h === undefined).toBe(number === undefined)
    if (h === undefined) return
    if (h === null) {
      // Never dropped without cause: a counted kind with no number, or one its rule can't give.
      expect(kind.of).not.toBe('money')
      if (typeof number === 'number' && kind.of === 'count') expect(number >= kind.min && number <= (kind.max ?? Infinity) && Number.isSafeInteger(number), `${key} ${number}`).toBe(false)
      if (typeof number === 'number' && kind.of === 'percent') expect([kind, ...(kind.or ?? [])].some(r => number >= r.min && number <= r.max), `${key} ${number}`).toBe(false)
      return
    }
    expect(ProblemSchema.shape.headline.safeParse(h).success).toBe(true)
    if (kind.of === 'money') {
      expect(h).toEqual({ words: kind.words })
      return
    }
    // A percent takes the words of the measure whose own range holds it.
    const rule = kind.of === 'percent' ? [kind, ...(kind.or ?? [])].find(r => r.words === h.words)! : kind
    expect(rule, `${key} ${h.words}`).toBeDefined()
    expect(h.figure).toMatch('decimals' in rule ? ([/^-?\d+%$/, /^-?\d+(\.\d)?%$/, /^-?\d+(\.\d{1,2})?%$/][rule.decimals] ?? /^-?\d+(\.\d+)?%$/) : /^\d{1,3}(,\d{3})*$/)
    const shown = Number(h.figure!.replace(/[,%]/g, ''))
    expect(Math.abs(shown - number!)).toBeLessThanOrEqual('decimals' in rule ? 0.501 / 10 ** rule.decimals : 0)
    expect(number!).toBeGreaterThanOrEqual(rule.min)
    expect(shown).toBeGreaterThanOrEqual(rule.min)
    expect(shown).toBeLessThanOrEqual(rule.max ?? Infinity)
    if (kind.of === 'count') expect(h.words).toBe(kind.words[shown === 1 ? 0 : 1])
  })
  it('holds the range before rounding, and shows a percent as finely as its tool can say it', () => {
    // From before the check named its measure: not over 2% of bounces, so it can only be complaints.
    expect(headlineOf('deliverability-drop', 1.96)).toEqual({ figure: '1.96%', words: 'marked as spam' })
    expect(headlineOf('deliverability-drop', 1.995)).toEqual({ figure: '2%', words: 'marked as spam' })
    expect(headlineOf('deliverability-drop', 0.15)).toEqual({ figure: '0.15%', words: 'marked as spam' })
    expect(headlineOf('deliverability-drop', -55.4)).toEqual({ figure: '-55%', words: 'open rate' })
    expect([0.09, -49.9, -101].map(n => headlineOf('deliverability-drop', n))).toEqual([null, null, null])
    expect(headlineOf('deliverability-drop', 2.04)?.figure).toBe('2%')
    expect(headlineOf('mer-drop', -19.96)).toBeNull()
    expect(headlineOf('mer-drop', Number.NaN)).toBeNull()
    expect([-26.8, -26.9, -27].map(n => headlineOf('mer-drop', n)?.figure)).toEqual(['-27%', '-27%', '-27%'])
  })
  it('takes the words of the measure the check named, whatever its size, and none for a number that measure can\'t give', () => {
    const drop = (n: number, measure: string | null) => headlineOf('deliverability-drop', n, measure)
    expect(drop(2.4, 'complaints')).toEqual({ figure: '2.4%', words: 'marked as spam' })
    expect(drop(2.4, 'bounces')).toEqual({ figure: '2.4%', words: 'bounced' })
    expect(drop(-55, 'opens')).toEqual({ figure: '-55%', words: 'open rate' })
    expect([drop(1.5, 'bounces'), drop(2.4, 'opens'), drop(2.4, null)]).toEqual([null, null, null])
    // A kind with one measure takes no notice of it.
    expect(headlineOf('mer-drop', -24, null)).toEqual({ figure: '-24%', words: 'revenue per ad dollar' })
  })
  it('reads as the approved cards do', () => {
    const said = (key: (typeof KIND_KEYS)[number], n: number) => { const h = headlineOf(key, n)!; return `${h.figure} ${h.words}` }
    expect([
      said('oversold', 4), said('out-of-stock', 3), said('low-stock', 4), said('low-stock', 1), said('returns-not-restocked', 11), said('open-returns', 6), said('support-backlog', 14),
      said('defect-ticket-cluster', 7), said('deliverability-drop', 2.8), said('flow-stopped', 5), said('mer-drop', -24), said('warehouse-lag', 9), said('open-returns', 1204),
      said('klaviyo-flow-break', 4), said('klaviyo-flow-break', 1),
    ]).toEqual([
      '4 units short', '3 products sold out', '4 days of stock left', '1 day of stock left', '11 items to restock', '6 returns waiting', '14 customers waiting',
      '7 complaints this week', '2.8% bounced', '5 days without a send', '-24% revenue per ad dollar', '9 orders not shipped', '1,204 returns waiting',
      '4 orders without a flow email', '1 order without a flow email',
    ])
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
