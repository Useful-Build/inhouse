// The validator and the normaliser. Ways it can fail, written down first:
//  1. a structurally wrong result (a missing field, an extra key, a decimal `minor`, a malformed currency, an unknown `sev`,
//     `area`, `coverage` or gap, a wrong type) saves anyway, or a cosmetic overrun fails the whole result;
//  2. a cut string is over its maximum, doesn't end with `…`, or splits a surrogate pair; a repeated key keeps the later item;
//  3. a bad `since` fails the result (it must become null at save: the validator keeps it a string);
//  4. a result past the cap isn't cut to it, a cut kind is lost instead of joining `more`, the overflow marks the run
//     incomplete (finding many things is no failure), a repeated kind counts toward the cap, or the cut drops a red item
//     while an amber one stays (the model's order decided it, so an urgent card could be lost); a bad `more` entry fails
//     the result, or one naming no kind, an item's kind or a repeat is kept; any count of kinds at any text length loses
//     a kind, names one twice or keeps more than the cap;
//  5. a suffixed key (`low-stock-mc-low`) isn't put back to its kind, a slug that names no kind saves, a
//     kind's area or severity drifts, or normalising twice changes the result again;
//  6. a bad lead (an unknown kind or tool, an empty fact, a wrong type, an extra key) fails the whole result instead of
//     being dropped and counted; a second lead of a kind or a ninth lead is kept; a long fact isn't cut; a result with
//     no leads list fails; a value other than the sales change's strict percent is kept (or cut) instead of nulled;
//  7. what the rules left out is lost to a slip (a suffixed kind, a severity its kind never has), counts nothing, or saves
//     malformed;
//  8. a result with every text at its limit in a three-byte script stays over the structured-output cap, loses an item to
//     get under it, or one already under the cap is cut.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { ITEMS_MAX, KIND_KEYS, LEADS_MAX, MorningCheckResultSchema, PROBLEM_KEYS, PROBLEM_KINDS } from '../../shared/contract/today.ts'
import { LEAD_KINDS } from '../../shared/contract/picks.ts'
import type { LeadKind } from '../../shared/contract/picks.ts'
import { LEADS } from '../../shared/picks.ts'
import type { ProblemKey } from '../../shared/contract/today.ts'
import { STRUCTURED_OUTPUT_MAX_BYTES, jsonBytes } from '../../shared/protocol/index.ts'
import { cut, kindOf, normaliseResult } from './normalise.ts'

const AMBER = '#b97a14'
const RED = '#b23c22'
const item = (key: string, over: Record<string, unknown> = {}) => ({
  key, sev: '#b23c22', area: 'Orders', title: 'Late orders', sub: '4 orders are past their ship date', cost: { minor: 119000, currency: 'USD' },
  costNote: 'in orders at risk', next: 'Email the 4 customers', found: [['Late orders', '4']], sources: [{ n: '#1042', text: 'Placed 9 days ago' }],
  since: '2026-11-20T09:00:00-05:00', ...over,
})
const lead = (kind: string, over: Record<string, unknown> = {}) => ({ kind, tool: Object.hasOwn(LEADS, kind) ? LEADS[kind as LeadKind].tool : 'shopify', fact: '$18,420 this week against $16,390 last week.', value: '12.4%', ...over })
const result = (over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items: [item('late-orders')], leads: [lead('sales-change')], ...over })
const bad = (raw: unknown) => 'invalid' in normaliseResult(raw)
const ok = (raw: unknown) => {
  const r = normaliseResult(raw)
  if ('invalid' in r) throw new Error('expected a valid result')
  return r.ok
}

describe('what the rules left out (failure 7)', () => {
  const left = (over: Record<string, unknown> = {}) => ({ rule: 1, kind: 'late-orders', count: 2, sev: AMBER, ...over })
  const kept = (e: unknown) => ok(result({ ignored: [e] }))
  it('keeps an entry, puts a suffixed kind back, gives a kind only its own severities, and drops one that left out nothing', () => {
    expect(kept(left()).result.ignored).toEqual([left()])
    const suffixed = kept(left({ kind: 'late-orders-mc-1' }))
    expect([suffixed.result.ignored, suffixed.counts.rekeyed]).toEqual([[left()], 1])
    const red = kept(left({ kind: 'oversold' }))
    expect([red.result.ignored, red.counts.corrected]).toEqual([[left({ kind: 'oversold', sev: RED })], 1])
    expect(kept(left({ count: 0 })).result.ignored).toEqual([])
  })
  it.each([['not a list', 'none'], ['not an entry', ['late-orders']], ['a kind it can\'t name', [left({ kind: 'stuck-carts' })]]])('refuses %s', (_what, ignored) => {
    expect(bad(result({ ignored }))).toBe(true)
  })
})

describe('a result over the structured-output cap (failure 8)', () => {
  const full = (ch: string) => {
    const s = (n: number) => ch.repeat(n)
    return result({
      items: KIND_KEYS.slice(0, ITEMS_MAX).map(key => item(key, {
        area: PROBLEM_KINDS[key].area, sev: PROBLEM_KINDS[key].sevs[0], title: s(120), sub: s(200), costNote: s(100), next: s(140), found: Array.from({ length: 6 }, () => [s(160), s(160)]), sources: Array.from({ length: 10 }, () => ({ n: s(40), text: s(160) })),
      })),
      leads: LEAD_KINDS.slice(0, LEADS_MAX).map(kind => lead(kind, { fact: s(100), value: null })),
    })
  }
  it.each([['three-byte', '検'], ['quoted', '"']])('fits with every text at its limit in %s characters, and keeps every item and row', (_what, ch) => {
    const raw = full(ch)
    expect(jsonBytes(raw)).toBeGreaterThan(STRUCTURED_OUTPUT_MAX_BYTES)
    const r = ok(raw)
    expect(jsonBytes(r.result)).toBeLessThanOrEqual(STRUCTURED_OUTPUT_MAX_BYTES)
    expect(r.result.items.map(i => i.key)).toEqual(KIND_KEYS.slice(0, ITEMS_MAX))
    for (const i of r.result.items) {
      expect([i.found.length, i.sources.length]).toEqual([6, 10])
      expect(i.title).toMatch(new RegExp(`^${ch}+…$`))
    }
    expect(r.result.leads).toHaveLength(LEADS_MAX)
    expect(r.counts.truncated).toBeGreaterThan(0)
  })
  it('leaves a three-byte result under the cap as it is', () => {
    const raw = result({ items: [item('late-orders', { title: '検'.repeat(120), sub: '検'.repeat(200) })] })
    expect(ok(raw)).toMatchObject({ result: { items: raw.items }, counts: { truncated: 0 } })
  })
})

describe('structural errors are invalid_result', () => {
  it('accepts the valid literal as it is', () => {
    expect(ok(result())).toEqual({ result: { ...result(), more: [], ignored: [] }, counts: { truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 } })
  })
  const MUTATIONS: [string, () => unknown][] = [
    ['an unknown sev on a slug that names no kind', () => result({ items: [item('stuck-carts', { sev: 'red' })] })],
    ['a slug that names no kind', () => result({ items: [item('stuck-carts')] })],
    ['a kind with a prefix, not a suffix', () => result({ items: [item('mc-low-stock')] })],
    ['a kind joined without a hyphen', () => result({ items: [item('low-stockx')] })],
    ['the server-only gap sent by the model', () => result({ gaps: ['too_many'] })],
  ]
  for (const [name, mutate] of MUTATIONS) it(`${name}`, () => expect(bad(mutate())).toBe(true))

  test.prop([fc.constantFrom(...MUTATIONS), fc.integer({ min: 0, max: 9 })])('a mutation stays invalid whatever else the result holds', ([, mutate], extra) => {
    // The padding is valid on its own, so the mutation is the only thing that can make the result invalid.
    const pads = KIND_KEYS.filter(k => k !== 'late-orders').slice(0, extra).map(k => item(k, { area: PROBLEM_KINDS[k].area, sev: PROBLEM_KINDS[k].sevs[0] }))
    expect(bad(result({ items: pads }))).toBe(false)
    const m = mutate() as Record<string, unknown>
    const padded = { ...m, items: [...(m.items as unknown[]), ...pads].slice(0, 10) }
    expect(bad(padded)).toBe(true)
  })

  it('keeps a bad since a string (the server nulls it at save, not here)', () => {
    expect(ok(result({ items: [item('late-orders', { since: 'last Tuesday' })] })).result.items[0].since).toBe('last Tuesday')
  })
})

describe('cosmetic overruns are fixed and counted', () => {
  it.each(['USD'])('keeps a cost in %s, whatever currency the store sells in', currency => {
    const r = ok(result({ items: [item('late-orders', { cost: { minor: 1, currency } })] }))
    expect(r.result.items[0].cost).toEqual({ minor: 1, currency })
    expect(r.counts.costsRemoved).toBe(0)
  })
  it('nulls a cost in a code that is no currency, keeps the item and counts it', () => {
    const r = ok(result({ items: [item('late-orders', { cost: { minor: 1, currency: 'XXX' } })] }))
    expect(r.result.items).toHaveLength(1)
    expect(r.result.items[0].cost).toBeNull()
    expect(r.counts).toEqual({ truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 1, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })
  })
  it('nulls a number the kind can\'t show, keeps the item and counts it; a null one, or none, isn\'t counted', () => {
    const number = (key: ProblemKey, n: unknown) => {
      const r = ok(result({ items: [item(key, { area: PROBLEM_KINDS[key].area, sev: PROBLEM_KINDS[key].sevs[0], number: n })] }))
      expect(r.result.items).toHaveLength(1)
      return [r.result.items[0].number, r.counts.numbersRemoved]
    }
    expect(number('oversold', 4)).toEqual([4, 0])
    expect(number('oversold', null)).toEqual([null, 0])
    expect(number('oversold', undefined)).toEqual([undefined, 0])
    for (const n of [0, -4, 2.5]) expect(number('oversold', n)).toEqual([null, 1])
    // A kind that leads with money has no number.
    expect(number('late-orders', 3)).toEqual([null, 1])
    expect(number('deliverability-drop', 2.84)).toEqual([2.8, 0])
  })
  it('keeps the measure a number was given with, and shows no number for one it can\'t name', () => {
    const drop = (measure: unknown) => {
      const it = ok(result({ items: [item('deliverability-drop', { area: 'Marketing', number: 2.4, measure })] })).result.items[0]
      return [it.number, it.measure]
    }
    expect(['complaints', 'bounces', 'spam', null].map(drop)).toEqual([[2.4, 'complaints'], [2.4, 'bounces'], [null, null], [null, null]])
  })
  it('cuts a 121-character title to 119 characters and an ellipsis', () => {
    const r = ok(result({ items: [item('late-orders', { title: 'a'.repeat(121) })] }))
    expect(r.result.items[0].title).toBe(`${'a'.repeat(119)}…`)
    expect(r.counts).toEqual({ truncated: 1, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })
  })
  it('drops a found row that is not a pair, and keeps the first 6 rows and the first 10 sources', () => {
    const found = [['a', '1'], ['b', '2', '3'], ['c'], ['d', '4'], ['e', '5'], ['f', '6'], ['g', '7'], ['h', '8'], ['i', '9']]
    const sources = Array.from({ length: 12 }, (_, i) => ({ n: `#${i}`, text: 't' }))
    const r = ok(result({ items: [item('late-orders', { found, sources })] }))
    expect(r.result.items[0].found).toEqual([['a', '1'], ['d', '4'], ['e', '5'], ['f', '6'], ['g', '7'], ['h', '8']])
    expect(r.result.items[0].sources.map(s => s.n)).toEqual(['#0', '#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8', '#9'])
    // 2 bad rows, 1 row past 6 (7 pairs left), 2 sources past 10.
    expect(r.counts).toEqual({ truncated: 0, dropped: 5, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })
  })
  it('keeps the first of a repeated key', () => {
    const r = ok(result({ items: [item('late-orders', { title: 'first' }), item('low-stock'), item('late-orders', { title: 'second' })] }))
    expect(r.result.items.map(i => [i.key, i.title])).toEqual([['late-orders', 'first'], ['low-stock', 'Late orders']])
    expect(r.counts.deduped).toBe(1)
  })
  it('11 items of the 8 kinds: the repeats drop before the cap, so nothing overflows and the result stays complete', () => {
    const kinds: ProblemKey[] = [...PROBLEM_KEYS, 'late-orders', 'oversold', 'low-stock']
    const items = kinds.map(k => item(k, { area: PROBLEM_KINDS[k].area, sev: PROBLEM_KINDS[k].sevs[0] }))
    const r = ok(result({ items, gaps: ['refunds'] }))
    expect(r.result.items.map(i => i.key)).toEqual([...PROBLEM_KEYS])
    expect(r.result).toMatchObject({ coverage: 'complete', gaps: ['refunds'] })
    expect(r.counts).toEqual({ truncated: 0, dropped: 0, deduped: 3, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })
  })
  it('the cap itself, reached here at 3: past it the items are cut and counted, their kinds lead `more`, and the coverage and gaps stay the model\'s', () => {
    const raw = result({ gaps: ['refunds'], more: ['warehouse-lag'], items: ['oversold', 'refund-spike', 'out-of-stock', 'late-orders', 'low-stock'].map(k => item(k, { area: PROBLEM_KINDS[k as ProblemKey].area, sev: PROBLEM_KINDS[k as ProblemKey].sevs[0] })) })
    const r = normaliseResult(raw, 3)
    if ('invalid' in r) throw new Error('expected a valid result')
    expect(r.ok.counts.overflow).toBe(2)
    expect(r.ok.result.items.map(i => i.key)).toEqual(['oversold', 'refund-spike', 'out-of-stock'])
    expect(r.ok.result).toMatchObject({ coverage: 'complete', gaps: ['refunds'], more: ['late-orders', 'low-stock', 'warehouse-lag'] })
    expect(ok(raw).counts.overflow).toBe(0)
    expect(ok(raw).result.more).toEqual(['warehouse-lag'])
  })
  it('`more` is never fatal: an entry naming no kind, an item\'s kind or a repeat is dropped and counted; a suffixed one goes back to its kind; none is none', () => {
    const r = ok(result({ more: ['low-stock', 'late-orders', 'stuck-carts', 7, 'low-stock', 'warehouse-lag-x', 'too_many'] }))
    expect(r.result.more).toEqual(['low-stock', 'warehouse-lag'])
    expect(r.counts.dropped).toBe(5)
    expect(ok(result()).result.more).toEqual([])
    expect(ok(result({ more: 'low-stock' })).result.more).toEqual([])
  })
  it('the cut keeps every red item before any amber one, whatever order the model gave them', () => {
    // Amber first, as a model listing the kinds in the prompt's order would: the three red ones come after the cap.
    const order: [ProblemKey, string][] = [['late-orders', AMBER], ['unpaid-orders', AMBER], ['open-returns', AMBER], ['refund-spike', RED], ['low-stock', AMBER], ['out-of-stock', RED], ['oversold', RED]]
    const raw = result({ items: order.map(([k, sev]) => item(k, { area: PROBLEM_KINDS[k].area, sev })) })
    const r = normaliseResult(raw, 4)
    if ('invalid' in r) throw new Error('expected a valid result')
    expect(r.ok.result.items.map(i => [i.key, i.sev])).toEqual([['refund-spike', RED], ['out-of-stock', RED], ['oversold', RED], ['late-orders', AMBER]])
    expect(r.ok.counts.overflow).toBe(3)
    // Under the cap nothing moves: the model's order is the stored order.
    expect(ok(raw).result.items.map(i => i.key)).toEqual(order.map(([k]) => k))
  })
  it(`the real cap: all ${KIND_KEYS.length} kinds at once keep ${ITEMS_MAX}, every red one among them`, () => {
    const items = KIND_KEYS.map(k => item(k, { area: PROBLEM_KINDS[k].area, sev: PROBLEM_KINDS[k].sevs.at(-1) }))
    const reds = items.filter(i => i.sev === RED).map(i => i.key)
    expect(reds.length).toBeGreaterThan(0)
    expect(reds.length).toBeLessThanOrEqual(ITEMS_MAX)
    const r = ok(result({ items }))
    expect(r.result.items).toHaveLength(ITEMS_MAX)
    expect(r.result.items.slice(0, reds.length).map(i => i.key)).toEqual(reds)
    expect(r.result.items.slice(reds.length).every(i => i.sev === AMBER)).toBe(true)
    expect(r.counts.overflow).toBe(KIND_KEYS.length - ITEMS_MAX)
    expect(r.result).toMatchObject({ coverage: 'complete', gaps: [] })
    expect(new Set([...r.result.items.map(i => i.key), ...r.result.more])).toEqual(new Set(KIND_KEYS))
  })
  // Any kinds in any order, each at a severity its kind takes, against any cap up to the real one (a result never holds more).
  const anyKinds = fc.shuffledSubarray([...KIND_KEYS], { minLength: 1 }).chain(keys => fc.tuple(fc.constant(keys), fc.array(fc.boolean(), { minLength: keys.length, maxLength: keys.length })))
  test.prop([anyKinds, fc.integer({ min: 1, max: ITEMS_MAX })])('any order against any cap: the reds are kept first, then the ambers, each in the order given, and nothing else is lost', ([keys, urgent], cap) => {
    const given = keys.map((k, i) => ({ key: k, sev: urgent[i] ? PROBLEM_KINDS[k].sevs.at(-1)! : PROBLEM_KINDS[k].sevs[0] }))
    const r = normaliseResult(result({ items: given.map(g => item(g.key, { area: PROBLEM_KINDS[g.key].area, sev: g.sev })) }), cap)
    if ('invalid' in r) throw new Error('expected a valid result')
    const kept = r.ok.result.items.map(i => ({ key: i.key, sev: i.sev }))
    const reds = given.filter(g => g.sev === RED)
    const ambers = given.filter(g => g.sev !== RED)
    expect(kept).toEqual(given.length <= cap ? given : [...reds, ...ambers].slice(0, cap))
    expect(r.ok.counts.overflow).toBe(Math.max(0, given.length - cap))
    // Never an amber item kept while a red one was dropped.
    if (kept.some(k => k.sev !== RED)) expect(kept.filter(k => k.sev === RED)).toEqual(reds)
    // Nothing is lost: what isn't kept is named in `more`, in the cut's order, and the run stays complete.
    expect(r.ok.result.more).toEqual(given.length <= cap ? [] : [...reds, ...ambers].slice(cap).map(g => g.key))
    expect(r.ok.result.coverage).toBe('complete')
    expect(r.ok.result.gaps).toEqual([])
  })
  // The one rule for caps, over any count of kinds and any text length in any script: every kind that holds is a card or
  // named in `more`, exactly once; at most the cap are cards, red ones first; every text is within the server's limits;
  // and the run's coverage is the model's, never made incomplete by how much it found.
  const SCRIPTS = ['a', 'é', '検', '😀'] as const
  const anyText = (max: number) => fc.tuple(fc.constantFrom(...SCRIPTS), fc.integer({ min: 1, max: max * 2 })).map(([ch, n]) => ch.repeat(n))
  const sizedItem = (key: ProblemKey, red: boolean) => fc.record({ title: anyText(120), sub: anyText(200), costNote: anyText(100), next: anyText(140), cell: anyText(160), text: anyText(160) })
    .map(t => item(key, { area: PROBLEM_KINDS[key].area, sev: red ? PROBLEM_KINDS[key].sevs.at(-1) : PROBLEM_KINDS[key].sevs[0], title: t.title, sub: t.sub, costNote: t.costNote, next: t.next, found: [[t.cell, t.cell]], sources: [{ n: '#1042', text: t.text }] }))
  const anyHolding = fc.shuffledSubarray([...KIND_KEYS]).chain(keys => fc.tuple(
    fc.constant(keys), fc.integer({ min: 0, max: keys.length }), fc.tuple(...keys.map(k => fc.boolean().chain(red => sizedItem(k, red)))),
  ))
  test.prop([anyHolding])('any count of kinds at any text length in any script: each is a card or in more, once; the cap holds; the run stays complete', ([keys, asItems, items]) => {
    const r = ok(result({ items: items.slice(0, asItems), more: keys.slice(asItems) }))
    expect(r.result.items.length).toBe(Math.min(asItems, ITEMS_MAX))
    const named = [...r.result.items.map(i => i.key), ...r.result.more]
    expect(named).toHaveLength(keys.length)
    expect(new Set(named)).toEqual(new Set(keys))
    // Past the cap the cut keeps the red ones first; under it the model's order stands.
    const reds = r.result.items.filter(i => i.sev === RED).length
    if (asItems > ITEMS_MAX) expect(r.result.items.slice(0, reds).every(i => i.sev === RED)).toBe(true)
    expect(MorningCheckResultSchema.safeParse(r.result).success).toBe(true)
    expect(r.result).toMatchObject({ coverage: 'complete', gaps: [] })
  })
  it('puts a suffixed key back to its kind and counts it; the longest kind wins; the kind then dedupes', () => {
    const r = ok(result({ items: [item('low-stock-mc-low', { area: 'Stock', sev: '#b97a14' }), item('late-orders-red'), item('low-stock-mc-2', { area: 'Stock', sev: '#b97a14' })] }))
    expect(r.result.items.map(i => i.key)).toEqual(['low-stock', 'late-orders'])
    expect(r.counts).toMatchObject({ rekeyed: 3, deduped: 1, corrected: 0 })
    expect(kindOf('out-of-stock-x')).toBe('out-of-stock')
    expect(kindOf('returns-not-restocked-1')).toBe('returns-not-restocked')
    expect(kindOf('stock')).toBeNull()
    expect(kindOf('open-returns-not-restocked')).toBe('returns-not-restocked')
    expect(kindOf('open-returns-2')).toBe('open-returns')
    expect(kindOf('mc-low-stock')).toBeNull()
    expect(kindOf('slow-stock')).toBeNull()
    // A kind after the leading one is a suffix, never the kind.
    expect(kindOf('oversold-low-stock')).toBe('oversold')
    expect(kindOf('late-orders-unpaid-orders')).toBe('late-orders')
    expect(kindOf('low-stock-out-of-stock')).toBe('low-stock')
    expect(kindOf('open-returns-returns-not-restocked')).toBe('open-returns')
  })
  test.prop([fc.constantFrom(...PROBLEM_KEYS), fc.array(fc.oneof(fc.constantFrom(...PROBLEM_KEYS), fc.stringMatching(/^[a-z0-9]{1,6}$/)), { minLength: 1, maxLength: 3 })])(
    'a kind and any suffix, other kinds in it too, names the leading kind unless a longer kind starts inside it', (kind, rest) => {
      const key = [kind, ...rest].join('-')
      const got = kindOf(key)
      expect(got).not.toBeNull()
      // The kind found starts at the key's start or inside the leading kind, and is never shorter than it.
      const at = `-${key}-`.indexOf(`-${got}-`)
      expect(at).toBeLessThan(kind.length)
      expect(got!.length).toBeGreaterThanOrEqual(kind.length)
      if (!PROBLEM_KEYS.some(k => k !== kind && k.length > kind.length && `-${key}-`.indexOf(`-${k}-`) < kind.length && `-${key}-`.includes(`-${k}-`))) expect(got).toBe(kind)
    },
  )
  it("sets a kind's area and a severity it doesn't take to the kind's, counted once each", () => {
    const r = ok(result({ items: [item('oversold', { area: 'Orders', sev: '#b97a14' }), item('late-orders', { area: 'Money', sev: '#b97a14' }), item('unpaid-orders', { area: 'Money', sev: 'red' })] }))
    expect(r.result.items.map(i => [i.key, i.area, i.sev])).toEqual([['oversold', 'Stock', '#b23c22'], ['late-orders', 'Orders', '#b97a14'], ['unpaid-orders', 'Money', '#b97a14']])
    expect(r.counts.corrected).toBe(4)
  })

  const anyItem = fc.record({
    key: fc.oneof(fc.constantFrom(...PROBLEM_KEYS), fc.tuple(fc.constantFrom(...PROBLEM_KEYS), fc.stringMatching(/^[a-z0-9]{1,6}$/)).map(([k, x]) => `${k}-${x}`)),
    area: fc.constantFrom('Orders', 'Stock', 'Money'),
    sev: fc.constantFrom('#b97a14', '#b23c22'),
  })
  test.prop([fc.array(anyItem, { maxLength: 12 })])('any mix of kinds and suffixes: one item per kind, each on its kind, and a second pass changes nothing', items => {
    const once = ok(result({ items: items.map(i => item(i.key, { area: i.area, sev: i.sev })) }))
    const keys = once.result.items.map(i => i.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const i of once.result.items) {
      expect(i.area).toBe(PROBLEM_KINDS[i.key].area)
      expect(PROBLEM_KINDS[i.key].sevs).toContain(i.sev)
    }
    // The kinds in order of their first appearance.
    expect(keys).toEqual([...new Set(items.map(i => kindOf(i.key)))])
    expect(once.counts.rekeyed).toBe(items.filter(i => !(PROBLEM_KEYS as readonly string[]).includes(i.key)).length)
    const twice = ok(once.result)
    expect(twice.result).toEqual(once.result)
    expect(twice.counts).toEqual({ truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })
  })

  it('cuts a long string with an astral character at the cut without splitting the pair', () => {
    expect(cut('a'.repeat(4) + '😀' + 'b', 6)).toBe('aaaa…')
    expect(cut('abc', 3)).toBe('abc')
    expect(cut('abcd', 3)).toBe('ab…')
  })

  it('cuts at a word boundary when spaces are present, and keeps a single word or leading spaces intact', () => {
    expect(cut('11 closed returns from Nov 19 are still open', 25)).toBe('11 closed returns from…')
    expect(cut('foo bar baz', 8)).toBe('foo bar…')
    expect(cut('foo bar baz', 9)).toBe('foo bar…')
    expect(cut('foo   bar baz', 10)).toBe('foo   bar…')
    expect(cut('foo   bar baz', 8)).toBe('foo…')
    expect(cut('   hello world', 7)).toBe('   hel…')
  })

  test.prop([fc.string({ minLength: 1, maxLength: 400 }), fc.string({ maxLength: 700 })])('any title and sub length saves, each cut to its maximum', (title, sub) => {
    const r = normaliseResult(result({ items: [item('late-orders', { title, sub })] }))
    expect('ok' in r).toBe(true)
    if ('ok' in r) {
      const it = r.ok.result.items[0]
      expect(it.title.length).toBeLessThanOrEqual(120)
      expect(it.sub.length).toBeLessThanOrEqual(200)
      expect(MorningCheckResultSchema.safeParse({ ...r.ok.result, gaps: [] }).success).toBe(true)
      if (title.length <= 120) expect(it.title).toBe(title)
      else expect(it.title.endsWith('…')).toBe(true)
    }
  })
})

describe('leads are never fatal (failure 6)', () => {
  const BAD: [string, unknown][] = [
    ['an unknown kind', lead('stuck-carts')],
    ['a tool the check does not read', lead('sales-change', { tool: 'stripe' })],
    ['an empty fact', lead('sales-change', { fact: '   ' })],
  ]
  for (const [name, bad] of BAD) {
    it(`${name}: the lead is dropped and counted, the rest of the result saves`, () => {
      const r = ok(result({ leads: [bad, lead('sell-out-soon', { value: null })] }))
      expect(r.result.items).toHaveLength(1)
      expect(r.result.leads).toEqual([lead('sell-out-soon', { value: null })])
      expect(r.counts.leadsDropped).toBe(1)
    })
  }

  it('keeps the first lead of a kind and the first eight, in order, and counts the rest', () => {
    const many = [...LEAD_KINDS, 'sales-change'].map(k => lead(k, { value: null }))
    const r = ok(result({ leads: [lead('order-value', { value: null }), ...many] }))
    expect(r.result.leads.map(l => l.kind)).toEqual(['order-value', ...LEAD_KINDS.filter(k => k !== 'order-value').slice(0, LEADS_MAX - 1)])
    expect(r.result.leads).toHaveLength(LEADS_MAX)
    expect(r.counts.leadsDropped).toBe(many.length + 1 - LEADS_MAX)
  })

  it('trims each lead and cuts a long fact (counted); a value is kept only as the sales change\'s unsigned percent, never cut', () => {
    const r = ok(result({ leads: [
      lead('sales-change', { fact: `  ${'x'.repeat(130)} `, value: ' -8.1% ' }), lead('refunds-rising', { value: 'Summit Fleece' }),
      lead('slow-stock', { value: '12.4%' }), lead('order-value', { value: 'v'.repeat(50) }),
    ] }))
    expect(r.result.leads.map(l => [l.kind, l.fact.length, l.value])).toEqual([['sales-change', 100, '8.1%'], ['refunds-rising', 44, null], ['slow-stock', 44, null], ['order-value', 44, null]])
    expect(r.result.leads[0]!.fact.endsWith('…')).toBe(true)
    expect(r.counts).toMatchObject({ truncated: 1, leadsDropped: 0 })
  })

  it('a sales change value that is not a strict percent is none, the lead kept: never truncated into its question', () => {
    for (const value of ['12.4% jump over last week', 'a'.repeat(50), '12.45%', '1,234%', 'Save $$ Pack', '']) {
      const r = ok(result({ leads: [lead('sales-change', { value })] }))
      expect(r.result.leads, value).toEqual([lead('sales-change', { value: null })])
    }
  })

  test.prop([fc.constantFrom(...LEAD_KINDS), fc.option(fc.string({ maxLength: 80 }), { nil: null })])('any kind and value: the stored value is null or the sales change\'s unsigned percent', (kind, value) => {
    const [kept] = ok(result({ leads: [lead(kind, { value })] })).result.leads
    expect(kept).toBeDefined()
    if (kept!.value !== null) {
      expect(kind).toBe('sales-change')
      expect(kept!.value).toMatch(/^\d{1,3}(\.\d)?%$/)
    }
  })

  it('a result with no leads list, or a list that is not one, has none (a v1 result still saves)', () => {
    const { leads: _l, ...v1 } = result()
    expect(ok(v1).result.leads).toEqual([])
    expect(ok(result({ leads: 'none' })).result.leads).toEqual([])
    expect(ok(v1).counts.leadsDropped).toBe(0)
  })

  test.prop([fc.array(fc.oneof(
    fc.record({ kind: fc.oneof(fc.constantFrom(...LEAD_KINDS), fc.string()), tool: fc.constantFrom('shopify', 'stripe'), fact: fc.string({ maxLength: 160 }), value: fc.option(fc.string({ maxLength: 60 }), { nil: null }) }),
    fc.anything(),
  ), { maxLength: 14 })])('any leads list: the result saves with at most 8 valid leads, one per kind, and every other entry counted', leads => {
    const r = ok(result({ leads }))
    expect(r.result.leads.length).toBeLessThanOrEqual(LEADS_MAX)
    expect(new Set(r.result.leads.map(l => l.kind)).size).toBe(r.result.leads.length)
    expect(r.result.leads.length + r.counts.leadsDropped).toBe(leads.length)
    expect(MorningCheckResultSchema.safeParse(r.result).success).toBe(true)
    // A second pass keeps them as they are.
    expect(ok(r.result).result.leads).toEqual(r.result.leads)
  })
})

// More tools than the store. Ways it can fail, written first:
//  7. a Shopify gap named as a unit is stored differently from its bare area (two gaps for one, or words that change);
//  8. another tool's kind is refused, or keeps a model's area or severity its kind doesn't take;
//  9. a lead naming a tool that isn't its kind's is kept (its question would ask one tool about another's figure).
describe('more tools than the store (failures 7 to 9)', () => {
  it("stores a Shopify unit by its bare area, once, and another tool's unit as it was named", () => {
    const r = ok(result({ coverage: 'incomplete', gaps: ['shopify:orders', 'orders', 'stripe:disputes', 'refunds'] }))
    expect(r.result.gaps).toEqual(['orders', 'stripe:disputes', 'refunds'])
    expect(bad(result({ gaps: ['stripe:everything'] }))).toBe(true)
  })
  it("takes another tool's kind, with its kind's area and a severity it takes", () => {
    const r = ok(result({ items: [item('dispute-deadline', { area: 'Orders', sev: '#b23c22' }), item('mer-drop', { area: 'Money', sev: '#b23c22' })] }))
    expect(r.result.items.map(i => [i.key, i.area, i.sev])).toEqual([['dispute-deadline', 'Money', '#b23c22'], ['mer-drop', 'Marketing', '#b97a14']])
    expect(r.counts.corrected).toBe(3)
  })
  it("drops a lead whose tool isn't its kind's, and counts it", () => {
    const r = ok(result({ leads: [lead('payout-next', { tool: 'shopify', value: null }), lead('payout-next', { value: null }), lead('sales-change', { tool: 'stripe' })] }))
    expect(r.result.leads.map(l => [l.kind, l.tool])).toEqual([['payout-next', 'stripe']])
    expect(r.counts.leadsDropped).toBe(2)
  })
})
