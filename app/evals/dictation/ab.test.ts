import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { buildProductPrompt, estimateTokens, judge, latencySummary, NOISE_FLOOR_MS, PROMPT_TOKEN_CAP, percentile, productNames, withinNoise } from './ab.ts'
import type { ArmRow } from './ab.ts'
import { PHRASES } from './dataset.ts'

describe('productNames', () => {
  const names = productNames(PHRASES)
  it('is every product of the set once, deterministically', () => {
    const fromSet = PHRASES.filter(p => p.kind === 'product').flatMap(p => p.entities)
    expect([...names].sort()).toEqual([...new Set(fromSet)].sort())
    expect(productNames(PHRASES)).toEqual(names)
  })
  it('puts the names more phrases say first and the rarest last, ties in set order', () => {
    // These two are also named in the mixed phrases, so they come before the names said once.
    expect(names.slice(0, 2)).toEqual(['Merino wool beanie', 'Linen duvet cover'])
    expect(names.slice(2)).toEqual(['Oat milk frother', 'Trail running socks', 'Ceramic pour over set', 'Cold brew concentrate', 'Walnut desk organizer', 'Recycled canvas tote', 'Hand poured soy candle', 'Titanium camp mug'])
  })
})

describe('buildProductPrompt', () => {
  it('lists the names in the order given, rare last, as one sentence', () => {
    const r = buildProductPrompt(['Merino wool beanie', 'Linen duvet cover', 'Titanium camp mug'])
    expect(r.prompt).toBe('Products: Merino wool beanie, Linen duvet cover, Titanium camp mug.')
    expect(r.used).toEqual(['Merino wool beanie', 'Linen duvet cover', 'Titanium camp mug'])
    expect(r.dropped).toEqual([])
  })
  it('is empty for no names, so the call sends no prompt at all', () => {
    expect(buildProductPrompt([]).prompt).toBe('')
    expect(buildProductPrompt(['', '  ']).prompt).toBe('')
  })
  it('trims, collapses spaces and drops repeats (case aside), keeping the first', () => {
    expect(buildProductPrompt([' Oat  milk frother ', 'oat milk frother', 'Mug']).used).toEqual(['Oat milk frother', 'Mug'])
  })
  it('drops the rarest names that pass the cap and lets a shorter later name still fit', () => {
    const many = Array.from({ length: 40 }, (_, i) => `Product number ${i}`)
    const r = buildProductPrompt(many, 30)
    expect(estimateTokens(r.prompt)).toBeLessThanOrEqual(30)
    expect(r.used).toEqual(many.slice(0, r.used.length))
    expect(r.dropped).toEqual(many.slice(r.used.length))
    const long = 'x'.repeat(200)
    expect(buildProductPrompt(['Mug', long, 'Cap'], 30).used).toEqual(['Mug', 'Cap'])
  })
  it('fits the whole fixture under the real cap', () => {
    const r = buildProductPrompt(productNames(PHRASES))
    expect(r.dropped).toEqual([])
    expect(estimateTokens(r.prompt)).toBeLessThan(PROMPT_TOKEN_CAP)
  })
  test.prop([fc.array(fc.string({ maxLength: 80 }), { maxLength: 60 }), fc.integer({ min: 0, max: 400 })])('stays under the cap, and used is an ordered subset of the names', (names, cap) => {
    const r = buildProductPrompt(names, cap)
    if (r.prompt !== '') expect(estimateTokens(r.prompt)).toBeLessThanOrEqual(cap)
    const norm = names.map(n => n.trim().replace(/\s+/g, ' ')).filter(n => n !== '')
    let at = 0
    for (const u of r.used) { at = norm.indexOf(u, at); expect(at).not.toBe(-1) }
    expect(new Set(r.used.map(u => u.toLowerCase())).size).toBe(r.used.length)
    expect(r.used.length + r.dropped.length).toBe(new Set(norm.map(n => n.toLowerCase())).size)
  })
})

describe('percentile', () => {
  it('is the nearest rank', () => {
    const v = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    expect(percentile(v, 50)).toBe(50)
    expect(percentile(v, 95)).toBe(100)
    expect(percentile(v, 0)).toBe(10)
    expect(percentile(v, 100)).toBe(100)
    expect(percentile([7], 95)).toBe(7)
  })
  it('does not depend on the order of the values, and does not change them', () => {
    const v = [30, 10, 20]
    expect(percentile(v, 50)).toBe(20)
    expect(v).toEqual([30, 10, 20])
  })
  it('throws on no values or a percentile outside 0..100', () => {
    expect(() => percentile([], 50)).toThrow()
    expect(() => percentile([1], 101)).toThrow()
    expect(() => percentile([1], -1)).toThrow()
  })
  test.prop([fc.array(fc.integer({ min: 0, max: 100000 }), { minLength: 1, maxLength: 80 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 })])('is a member of the values, within their range and never decreasing in p', (v, a, b) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a]
    expect(v).toContain(percentile(v, lo))
    expect(percentile(v, lo)).toBeLessThanOrEqual(percentile(v, hi))
    expect(percentile(v, 0)).toBe(Math.min(...v))
    expect(percentile(v, 100)).toBe(Math.max(...v))
  })
})

describe('latencySummary', () => {
  it('leaves failed calls out of the percentiles and counts them', () => {
    expect(latencySummary([{ ms: 100 }, { ms: null }, { ms: 300 }, { ms: 200 }])).toEqual({ n: 3, failed: 1, p50: 200, p95: 300 })
  })
  it('has no percentiles when every call failed', () => {
    expect(latencySummary([{ ms: null }])).toEqual({ n: 0, failed: 1, p50: null, p95: null })
    expect(latencySummary([])).toEqual({ n: 0, failed: 0, p50: null, p95: null })
  })
})

describe('withinNoise', () => {
  it('allows faster, and slower by the floor or by the share, whichever is more', () => {
    expect(withinNoise(1000, 500)).toBe(true)
    expect(withinNoise(1000, 1150)).toBe(true)
    expect(withinNoise(1000, 1151)).toBe(false)
    expect(withinNoise(200, 200 + NOISE_FLOOR_MS)).toBe(true)
    expect(withinNoise(200, 200 + NOISE_FLOOR_MS + 1)).toBe(false)
  })
})

const row = (kind: string, ok: boolean, ms: number | null): ArmRow => ({ id: `${kind}-${ok}-${ms}`, kind, reference: '', hypothesis: '', wer: 0, entities: [{ entity: 'e', ok }], ms })
/** `n` product rows with `exact` of them right, all taking `ms`, plus an order row. */
const arm = (exact: number, ms: number, n = 10, orderOk = true): ArmRow[] => [...Array.from({ length: n }, (_, i) => row('product', i < exact, ms)), row('order', orderOk, ms)]

describe('judge', () => {
  it('passes when the latency is within noise and more product names are exact', () => {
    const v = judge(arm(7, 1000), arm(9, 1050))
    expect(v).toMatchObject({ pass: true, p50Ok: true, p95Ok: true, productsUp: true })
  })
  it('fails when the product names are no better, or worse', () => {
    expect(judge(arm(7, 1000), arm(7, 1000))).toMatchObject({ pass: false, productsUp: false })
    expect(judge(arm(7, 1000), arm(6, 1000))).toMatchObject({ pass: false, productsUp: false })
  })
  it('fails when either percentile is slower than noise', () => {
    expect(judge(arm(7, 1000), arm(10, 1500))).toMatchObject({ pass: false, p50Ok: false, p95Ok: false, productsUp: true })
    // p50 the same, a slow tail: ten calls for the route, the prompt's last two take far longer.
    const slowTail = [...arm(10, 1000).slice(0, 8), row('product', true, 3000), row('product', true, 3000), row('order', true, 1000)]
    expect(judge(arm(7, 1000), slowTail)).toMatchObject({ pass: false, p50Ok: true, p95Ok: false })
  })
  it('does not pass on a win the arm could not measure', () => {
    const noAnswers = [row('product', true, null)]
    expect(judge(arm(7, 1000), noAnswers).pass).toBe(false)
    expect(judge(noAnswers, arm(7, 1000)).pass).toBe(false)
  })
  it('fails when the prompt arm has more failed calls than the route, even if the calls that answered are fast', () => {
    const timedOut = [...arm(10, 1000), row('product', false, null), row('product', false, null)]
    const v = judge(arm(7, 1000), timedOut)
    expect(v).toMatchObject({ pass: false, p50Ok: true, p95Ok: true, productsUp: true, failuresOk: false })
    expect(v.reasons[0]).toContain('failed calls: route 0, prompt 2')
    // The same failures on both arms are not a loss for the prompt.
    expect(judge([...arm(7, 1000), row('product', false, null), row('product', false, null)], timedOut)).toMatchObject({ failuresOk: true })
  })
  it('does not pass when the set has no product names', () => {
    const v = judge([row('order', true, 1000)], [row('order', true, 1000)])
    expect(v.pass).toBe(false)
    expect(v.reasons.at(-1)).toContain('none in the set')
  })
  it('says why, one line each for p50, p95 and the product names', () => {
    const v = judge(arm(7, 1000), arm(9, 1050))
    expect(v.reasons).toHaveLength(3)
    expect(v.reasons[0]).toContain('p50')
    expect(v.reasons[2]).toContain('70%')
  })
})
