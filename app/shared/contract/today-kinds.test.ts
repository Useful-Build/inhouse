// The store check's kinds and read units as plain tables. Ways they could fail, written first:
//  1. Shopify's eight kinds move, change their words, or need a tool besides the store (a Shopify-only brand's check,
//     receipt and cards would change);
//  2. a kind is read from a unit of a tool it doesn't need, needs a tool the check can't name, or takes a severity or
//     area the card can't draw;
//  3. a kind's fixed words break the copy rules or repeat another kind's receipt row;
//  4. a gap's stored form, its words and its unit don't round-trip (a summary written now reads back wrong, or a
//     Shopify gap stops reading as its bare area);
//  5. a tool's kinds leak into a brand that hasn't connected it.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  AREAS, CHECK_TOOLS, GAPS, GAP_AREAS, KIND_KEYS, PROBLEM_KEYS, PROBLEM_KINDS, READ_UNITS, SEVERITIES, TOOL_KIND_KEYS,
  gapOf, gapWords, kindsOfTools, unitOf, unitParts, unitsOf,
} from './today-kinds.ts'
import { LOGO_KEYS } from '../known-logo.ts'
import { CHECK_TOOLS as LOGO_CHECK_TOOLS } from '../logo-keys.ts'

describe('the check tools (failure 2)', () => {
  // A tool's key is the logo key its verified address earns; a key the logo table names differently drops that tool's
  // cards, leads and starters.
  it('are the canonical logo keys, every one the logo table holds or will hold under that name', () => {
    expect(CHECK_TOOLS).toEqual(['shopify', 'stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale', 'slack'])
    expect(CHECK_TOOLS).toEqual(LOGO_CHECK_TOOLS)
    for (const t of CHECK_TOOLS) expect(LOGO_KEYS, t).toContain(t)
  })
})

describe("Shopify's eight (failure 1)", () => {
  it('keep their keys, order and store-only needs, first among every kind', () => {
    expect(PROBLEM_KEYS).toEqual(['late-orders', 'unpaid-orders', 'open-returns', 'returns-not-restocked', 'refund-spike', 'low-stock', 'out-of-stock', 'oversold'])
    expect(KIND_KEYS.slice(0, 8)).toEqual([...PROBLEM_KEYS])
    for (const k of PROBLEM_KEYS) expect(PROBLEM_KINDS[k].tools, k).toEqual(['shopify'])
  })
  it('read the same store areas as before other tools', () => {
    const areas = Object.fromEntries(PROBLEM_KEYS.map(k => [k, PROBLEM_KINDS[k].reads.map(u => gapOf(u))]))
    expect(areas).toEqual({
      'late-orders': ['orders'], 'unpaid-orders': ['orders'], 'open-returns': ['returns', 'orders'], 'returns-not-restocked': ['returns', 'inventory'],
      'refund-spike': ['refunds'], 'low-stock': ['stock'], 'out-of-stock': ['orders', 'products', 'inventory'], oversold: ['products', 'inventory'],
    })
  })
})

describe('every kind (failures 2 and 3)', () => {
  it('needs known tools, reads only units of those tools and covers each of them, and draws a known area and severities', () => {
    expect(new Set(KIND_KEYS).size).toBe(KIND_KEYS.length)
    expect(KIND_KEYS.length).toBe(PROBLEM_KEYS.length + TOOL_KIND_KEYS.length)
    for (const k of KIND_KEYS) {
      const d = PROBLEM_KINDS[k]
      expect(d.tools.length, k).toBeGreaterThan(0)
      for (const t of d.tools) expect(CHECK_TOOLS, k).toContain(t)
      for (const u of d.reads) expect(d.tools, `${k} reads ${u}`).toContain(unitParts(u).tool)
      for (const t of d.tools) expect(d.reads.some(u => unitParts(u).tool === t), `${k} reads nothing of ${t}`).toBe(true)
      expect(AREAS, k).toContain(d.area)
      expect(d.sevs.length, k).toBeGreaterThan(0)
      for (const s of d.sevs) expect(SEVERITIES, k).toContain(s)
      expect(['chat', 'reconnect'], k).toContain(d.actionKind)
    }
  })
  it('has fixed words in plain copy, a rule written as the rest of a sentence, and a receipt row of its own', () => {
    for (const k of KIND_KEYS) {
      const { rule, label, name, ask, fix, thresholdNote } = PROBLEM_KINDS[k]
      for (const text of [rule, label, name, ask, ...(fix === undefined ? [] : [fix]), ...(thresholdNote === undefined ? [] : [thresholdNote])]) {
        expect(text.trim().length, k).toBeGreaterThan(0)
        expect(text, k).not.toMatch(/—|–/)
      }
      expect(rule, k).toMatch(/^[a-z].*\.$/)
      expect(ask, k).toMatch(/[?.]$/)
    }
    expect(new Set(KIND_KEYS.map(k => PROBLEM_KINDS[k].label)).size).toBe(KIND_KEYS.length)
  })
})

describe('gaps and units (failure 4)', () => {
  it("a Shopify gap is its bare area either way it's named, and reads as it always did", () => {
    for (const a of GAP_AREAS) {
      expect(unitOf(a)).toBe(`shopify:${a}`)
      expect(gapOf(unitOf(`shopify:${a}`)!)).toBe(a)
      expect(gapWords(a)).toBe(a)
    }
    expect(gapWords('stripe:disputes')).toBe('Stripe disputes')
    expect(gapWords('triplewhale:metrics')).toBe('Triple Whale metrics')
    // The server's own reads: stored and worded as a gap, never one the model may name.
    expect([unitOf('stock'), gapOf('shopify:stock'), gapWords('stock'), (GAPS as readonly string[]).includes('stock')]).toEqual(['shopify:stock', 'stock', 'stock levels', false])
    expect(unitOf('payments')).toBeNull()
    expect(gapWords('too_many')).toBe('too_many')
  })
  prop.prop([fc.constantFrom(...GAPS)])('every gap names one unit, and its stored form names it back with distinct words', g => {
    const u = unitOf(g)!
    expect(READ_UNITS).toContain(u)
    expect(unitOf(gapOf(u))).toBe(u)
    const others = READ_UNITS.filter(x => x !== u).map(x => gapWords(gapOf(x)))
    expect(others).not.toContain(gapWords(gapOf(u)))
  })
  it('gives every tool at least one unit', () => {
    for (const t of CHECK_TOOLS) expect(unitsOf(t).length, t).toBeGreaterThan(0)
  })
})

describe('the kinds of the tools a brand connected (failure 5)', () => {
  it("Shopify alone is Shopify's eight; a cross-tool kind needs every one of its tools", () => {
    expect(kindsOfTools(['shopify'])).toEqual([...PROBLEM_KEYS])
    expect(kindsOfTools(['stripe'])).toEqual(['dispute-deadline', 'payout-failed', 'payment-decline-spike', 'fraud-warning'])
    expect(kindsOfTools(['shopify', 'klaviyo'])).toEqual([...PROBLEM_KEYS, 'flow-stopped', 'deliverability-drop', 'klaviyo-flow-break'])
    expect(kindsOfTools(['shipbob', 'shopify'])).not.toContain('fulfillment-wismo-risk')
    expect(kindsOfTools(['shipbob', 'shopify', 'gorgias'])).toContain('fulfillment-wismo-risk')
    expect(kindsOfTools([])).toEqual([])
  })
})
