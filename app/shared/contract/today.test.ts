// Today's contract (p4-w3.md sections 2 and 7). Ways it can fail, written down first:
//  1. the wire schema keeps a keyword the API's constrained decoding refuses (maxLength, minItems, pattern, format, ...),
//     so the first real run is rejected; or drops a limit instead of moving it into the field's description;
//  2. the wire schema is over the SDK's cap (16 KiB, 64 levels) and is refused at parse;
//  3. the largest result the wire allows (ITEMS_MAX items, every text at its wire limit) is over R3's 64 KiB
//     `structuredOutput` cap (the test holds it under 60 KiB), or a wire limit is looser than the server's, so a result
//     the model was allowed to write doesn't parse;
//  4. a full result at the lengths real checks write is under the cap in English and over it in another script, where a
//     character takes two or three bytes; or any count of items up to the cap, at up to twice those lengths in any
//     script, with every other kind named in `more`, is over it;
//  5. the wire doesn't always ask for `more` or `ignored`, or takes a `more` entry that names no kind.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { OutputFormat, STRUCTURED_OUTPUT_MAX_BYTES } from '../protocol/index.ts'
import { CHECK_TOOLS, GAPS, ITEMS_MAX, KIND_KEYS, LEADS_MAX, MorningCheckResultSchema, MorningCheckWireResultSchema, PROBLEM_KEYS, SEVERITIES, AREAS, WIRE_CELL_MAX, WIRE_SOURCE_TEXT_MAX, morningCheckWireSchema, reduceSchema } from './today.ts'
import { MEASURES } from './today-kinds.ts'
import { LEAD_KINDS } from './picks.ts'
import { LEADS } from '../picks.ts'
import { CHECK_RULES_MAX } from './today-reasons.ts'

const REFUSED = ['maxLength', 'minLength', 'maxItems', 'minItems', 'pattern', 'format', 'minimum', 'maximum', '$schema', 'additionalItems']
const keysOf = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) for (const x of v) keysOf(x, out)
  else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      // `properties` names fields: only its values are schemas.
      if (k === 'properties') for (const s of Object.values(x as object)) keysOf(s, out)
      else {
        out.add(k)
        keysOf(x, out)
      }
    }
  }
  return out
}

describe('the wire schema', () => {
  const wire = morningCheckWireSchema()
  it('holds none of the refused keywords, and every object is closed', () => {
    const keys = keysOf(wire)
    for (const k of REFUSED) expect(keys.has(k), k).toBe(false)
    const closed = (n: unknown): boolean => {
      if (Array.isArray(n)) return n.every(closed)
      if (n === null || typeof n !== 'object') return true
      const o = n as Record<string, unknown>
      const types = Array.isArray(o.type) ? o.type : [o.type]
      return (!types.includes('object') || o.additionalProperties === false) && Object.values(o).every(closed)
    }
    expect(closed(wire)).toBe(true)
  })

  it('closes every object node, the `cost` money object included, and writes each nullable as anyOf with a null type', () => {
    const objects: { path: string; closed: boolean }[] = []
    const walk = (n: unknown, path: string): void => {
      if (Array.isArray(n)) return n.forEach((x, i) => walk(x, `${path}[${i}]`))
      if (n === null || typeof n !== 'object') return
      const o = n as Record<string, unknown>
      const types = Array.isArray(o.type) ? o.type : [o.type]
      if (types.includes('object')) objects.push({ path, closed: o.additionalProperties === false })
      for (const [k, v] of Object.entries(o)) {
        if (k === 'properties') for (const [p, sch] of Object.entries(v as object)) walk(sch, `${path}.${p}`)
        else walk(v, `${path}.${k}`)
      }
    }
    walk(wire, 'wire')
    expect(objects.length).toBe(6) // the result, an item, its cost (inside the anyOf), a source, a lead and an entry of what a rule left out
    expect(objects.filter(o => !o.closed)).toEqual([])
    expect(objects.some(o => o.path.includes('cost'))).toBe(true)
    const item = (wire.properties as { items: { items: { properties: Record<string, unknown> } } }).items.items.properties
    expect(item.cost).toMatchObject({ anyOf: [{ type: 'object', additionalProperties: false }, { type: 'null' }] })
    expect(item.since).toMatchObject({ anyOf: [{ type: 'string' }, { type: 'null' }] })
    const lead = (wire.properties as { leads: { items: { properties: Record<string, unknown> } } }).leads.items.properties
    expect(lead.value).toMatchObject({ anyOf: [{ type: 'string' }, { type: 'null' }] })
    expect(lead.kind).toMatchObject({ type: 'string', enum: [...LEAD_KINDS] })
    expect(JSON.stringify(wire)).not.toMatch(/"type":\[/)
  })

  it("tells the model prompt v2's terms only, while the server parses every tool's kinds, gaps and leads", () => {
    // The title is prompt v2's (a renamed test is a declared removal). Prompt v3 names every tool's terms, so the wire
    // now tells the model what the server parses, every kind, area, gap, lead kind and tool.
    const props = wire.properties as Record<string, { items: { enum?: string[]; properties: Record<string, { enum?: string[] }> } }>
    expect(props.gaps!.items.enum).toEqual([...GAPS])
    expect(props.items!.items.properties.key!.enum).toEqual([...KIND_KEYS])
    expect(props.items!.items.properties.key!.enum!.slice(0, PROBLEM_KEYS.length)).toEqual([...PROBLEM_KEYS])
    expect(props.items!.items.properties.area!.enum).toEqual([...AREAS])
    expect(props.leads!.items.properties.kind!.enum).toEqual([...LEAD_KINDS])
    expect(props.leads!.items.properties.tool!.enum).toEqual([...CHECK_TOOLS])
    for (const k of LEAD_KINDS) expect(CHECK_TOOLS, k).toContain(LEADS[k].tool)
    const wider = {
      coverage: 'incomplete', gaps: ['orders', 'stripe:disputes'], leads: [{ kind: 'payout-next', tool: 'stripe', fact: 'A payout on Friday.', value: null }],
      items: [{ key: 'dispute-deadline', sev: SEVERITIES[0], area: 'Money', title: 't', sub: '', cost: null, costNote: '', next: 'n', found: [], sources: [], since: null }],
    }
    expect(MorningCheckResultSchema.safeParse(wider).success).toBe(true)
  })

  it("moves each maximum into the field's description", () => {
    type Described = { description?: string; items: { description?: string; items: { description?: string }; properties: Record<string, Described> }; properties: Record<string, Described> }
    const item = (wire.properties as { items: Described }).items
    expect(item.items.properties.title!.description).toBe('at most 120 characters; at least 1 character')
    expect(item.items.properties.found!.description).toBe('at most 6 items')
    expect(item.items.properties.since).toMatchObject({ description: 'at most 40 characters' })
  })

  it("tells the model the server's item cap, and the wire's own limits for a found cell and a source's text", () => {
    type Node = { description?: string; items: Node; properties: Record<string, Node> }
    const items = (wire.properties as { items: Node }).items
    expect(items.description).toBe(`at most ${ITEMS_MAX} items`)
    expect(items.items.properties.found!.items.items.description).toBe(`at most ${WIRE_CELL_MAX} characters`)
    expect(items.items.properties.sources!.description).toBe('at most 10 items')
    expect(items.items.properties.sources!.items.properties.n!.description).toBe('at most 40 characters; at least 1 character')
    expect(items.items.properties.sources!.items.properties.text!.description).toBe(`at most ${WIRE_SOURCE_TEXT_MAX} characters`)
  })

  it('passes the SDK caps (16 KiB, 64 levels) as P3 checks them', () => {
    expect(OutputFormat.safeParse({ type: 'json_schema', schema: wire }).success).toBe(true)
    expect(JSON.stringify(wire).length).toBeLessThan(16 * 1024)
  })

  it('has no anyOf node with a sibling type or properties, and no oneOf, allOf, not or $ref anywhere', () => {
    const bad: string[] = []
    const walk = (n: unknown, path: string): void => {
      if (Array.isArray(n)) return n.forEach((x, i) => walk(x, `${path}[${i}]`))
      if (n === null || typeof n !== 'object') return
      const o = n as Record<string, unknown>
      if ('anyOf' in o && ('type' in o || 'properties' in o)) bad.push(`${path}: anyOf beside type or properties`)
      for (const k of ['oneOf', 'allOf', 'not', '$ref']) if (k in o) bad.push(`${path}: ${k}`)
      for (const [k, v] of Object.entries(o)) {
        if (k === 'properties') for (const [p, sch] of Object.entries(v as object)) walk(sch, `${path}.${p}`)
        else walk(v, `${path}.${k}`)
      }
    }
    walk(wire, 'wire')
    expect(bad).toEqual([])
  })

  it('refuses oneOf, allOf, not and $ref when it reduces', () => {
    for (const k of ['oneOf', 'allOf', 'not', '$ref']) expect(() => reduceSchema({ [k]: [] })).toThrow(k)
  })

  it('refuses a union that is not a nullable', () => {
    expect(() => reduceSchema({ anyOf: [{ type: 'string' }, { type: 'number' }] })).toThrow()
  })
})

// The largest result the wire allows: ITEMS_MAX items, every text at its wire limit.
describe('the largest valid result', () => {
  const s = (n: number) => 'a'.repeat(n)
  const longest = <T extends string>(xs: readonly T[]): T => xs.reduce((a, b) => (b.length > a.length ? b : a))
  /** An item with every text at its limit: the wire's for a found cell and a source's text, or the given ones. */
  const item = (cell: number, sourceText: number) => ({
    key: longest(KIND_KEYS), sev: SEVERITIES[0], area: longest(AREAS), title: s(120), sub: s(200), cost: { minor: Number.MAX_SAFE_INTEGER, currency: 'USD' },
    number: Number.MAX_SAFE_INTEGER, measure: longest(MEASURES), costNote: s(100), next: s(140), found: Array.from({ length: 6 }, () => [s(cell), s(cell)]), sources: Array.from({ length: 10 }, () => ({ n: s(40), text: s(sourceText) })), since: s(40),
  })
  const leads = [...LEAD_KINDS].sort((a, b) => b.length - a.length).slice(0, LEADS_MAX).map(kind => ({ kind, tool: longest(CHECK_TOOLS), fact: s(100), value: kind === 'sales-change' ? '100.0%' : null }))
  // `more` at its longest: every kind (the wire takes it; the server keeps only those that aren't items).
  const result = (n: number, cell: number, sourceText: number) => ({ coverage: 'complete', gaps: [...GAPS], items: Array.from({ length: n }, () => item(cell, sourceText)), leads, more: [...KIND_KEYS], ignored: Array.from({ length: CHECK_RULES_MAX }, () => ({ rule: CHECK_RULES_MAX, kind: longest(KIND_KEYS), count: 100_000, sev: SEVERITIES[0] })) })
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

  it('is valid and under 60 KiB as JSON (ASCII text: a character outside it takes more bytes, and R3 caps bytes)', () => {
    const big = result(ITEMS_MAX, WIRE_CELL_MAX, WIRE_SOURCE_TEXT_MAX)
    expect(MorningCheckWireResultSchema.safeParse(big).success).toBe(true)
    expect(MorningCheckResultSchema.safeParse(big).success).toBe(true)
    expect(bytes(big)).toBeLessThan(60 * 1024)
    expect(60 * 1024).toBeLessThan(STRUCTURED_OUTPUT_MAX_BYTES)
  })

  it('takes no item, found cell or source text past its limit, each of which the server still reads', () => {
    const wireTakes = (v: unknown) => MorningCheckWireResultSchema.safeParse(v).success
    expect(wireTakes(result(ITEMS_MAX + 1, 1, 1))).toBe(false)
    expect(wireTakes(result(1, WIRE_CELL_MAX + 1, 1))).toBe(false)
    expect(wireTakes(result(1, 1, WIRE_SOURCE_TEXT_MAX + 1))).toBe(false)
    // What earlier results stored, and what the normaliser cuts to: the server's own limits are wider.
    expect(MorningCheckResultSchema.safeParse(result(1, 160, 160)).success).toBe(true)
  })

  it('always asks for `more`, and takes in it only kind keys', () => {
    const big = result(1, 1, 1)
    const { more: _more, ...without } = big
    expect(MorningCheckWireResultSchema.safeParse(without).success).toBe(false)
    expect(MorningCheckResultSchema.safeParse(without).success).toBe(true)
    expect(MorningCheckWireResultSchema.safeParse({ ...big, more: [] }).success).toBe(true)
    expect(MorningCheckWireResultSchema.safeParse({ ...big, more: ['too_many'] }).success).toBe(false)
  })

  it("always asks for `ignored`; the server still reads a result written before the wire did", () => {
    const { ignored: _ignored, ...older } = result(1, 1, 1)
    expect(MorningCheckWireResultSchema.safeParse(older).success).toBe(false)
    expect(MorningCheckResultSchema.safeParse(older).success).toBe(true)
  })

  it('always asks each item for `number`, null when it has none; the server still reads an item stored without one', () => {
    const big = result(1, 1, 1)
    const { number: _number, ...older } = big.items[0]!
    expect(MorningCheckWireResultSchema.safeParse({ ...big, items: [older] }).success).toBe(false)
    expect(MorningCheckResultSchema.safeParse({ ...big, items: [older] }).success).toBe(true)
    expect(MorningCheckWireResultSchema.safeParse({ ...big, items: [{ ...older, number: null }] }).success).toBe(true)
  })
  it('always asks each item for `measure`, null when it has none; the server still reads an item stored without one', () => {
    const big = result(1, 1, 1)
    const { measure: _measure, ...older } = big.items[0]!
    expect(MorningCheckWireResultSchema.safeParse({ ...big, items: [older] }).success).toBe(false)
    expect(MorningCheckResultSchema.safeParse({ ...big, items: [older] }).success).toBe(true)
    expect(MorningCheckWireResultSchema.safeParse({ ...big, items: [{ ...older, measure: null }] }).success).toBe(true)
  })

  it("needs the wire's limits: ITEMS_MAX items at the server's text limits are over the cap", () => {
    const wide = result(ITEMS_MAX, 160, 160)
    expect(MorningCheckResultSchema.safeParse(wide).success).toBe(true)
    expect(bytes(wide)).toBeGreaterThan(STRUCTURED_OUTPUT_MAX_BYTES)
  })
})

// A full result at the lengths real checks write (about 0.8 KB an item in English, as the graded busy day's cards are),
// in scripts whose characters take more bytes. Every text at its limit in three-byte characters can't fit the cap at
// any useful length, so this holds what brands write, not the limits.
describe('a full result at realistic lengths, in other scripts', () => {
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length
  const ACCENTED: Record<string, string> = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', n: 'ñ', c: 'ç', A: 'Á', E: 'É', O: 'Ó' }
  /** Every vowel accented (two bytes each): more accents than any Latin-script language writes. */
  const accented = (t: string) => t.replace(/[aeiouncAEO]/g, ch => ACCENTED[ch])
  /** Every letter a three-byte character, at the English length: CJK text says the same in fewer characters, so this is over what it takes. */
  const cjk = (t: string) => t.replace(/[A-Za-z]/g, '検')
  const item = (text: (t: string) => string) => ({
    key: 'dispute-deadline', sev: SEVERITIES[0], area: 'Money',
    title: text('3 disputes need evidence before Thursday'),
    sub: text('Stripe has 3 open disputes worth $412.50 with evidence due in the next 4 days. One of them closes tomorrow at 5 PM.'),
    cost: { minor: 41250, currency: 'USD' }, number: null, measure: null, costNote: text('The disputed amount if all three are lost'),
    next: text('Open each dispute in Stripe and upload the delivery proof and the order emails'),
    found: [['Open disputes', '3'], ['Earliest deadline', 'June 2, 5:00 PM'], ['Total disputed', '$412.50'], ['Reason given most', 'Product not received']].map(row => row.map(text)),
    sources: [
      { n: 'dp_1PqR8x2eZvKY', text: text('Dispute for order #1042, $189.00, due June 2') },
      { n: 'dp_1PqT3m7aWcLN', text: text('Dispute for order #1067, $134.50, due June 4') },
      { n: 'dp_1PqV9k4bXdMP', text: text('Dispute for order #1071, $89.00, due June 5') },
    ],
    since: '2026-05-28T14:10:00Z',
  })
  const full = (text: (t: string) => string) => ({
    coverage: 'incomplete', gaps: [...GAPS].slice(0, 3), items: Array.from({ length: ITEMS_MAX }, () => item(text)),
    leads: [...LEAD_KINDS].slice(0, LEADS_MAX).map(kind => ({ kind, tool: CHECK_TOOLS[0], fact: text('Sales are up on last week, mostly from the two new mugs'), value: kind === 'sales-change' ? '12.4%' : null })),
    more: KIND_KEYS.slice(ITEMS_MAX), ignored: [{ rule: 1, kind: 'late-orders', count: 2, sev: SEVERITIES[0] }],
  })

  it('an item in English is the size real cards are, about 0.8 KB', () => {
    const one = bytes(item(t => t))
    expect(one).toBeGreaterThan(700)
    expect(one).toBeLessThan(1000)
  })

  it.each([['English', (t: string) => t], ['accented Latin', accented], ['CJK', cjk]] as const)('%s: valid, and under the structured-output cap', (_name, text) => {
    const result = full(text)
    expect(MorningCheckWireResultSchema.safeParse(result).success).toBe(true)
    expect(bytes(result)).toBeLessThan(STRUCTURED_OUTPUT_MAX_BYTES)
  })

  // Any count of items up to the cap, every text from empty to twice the real card's length (cut at its wire limit), in
  // a script of 1 to 4 bytes a character (a 4-byte one counts as two characters, so it is never the worst), with every
  // other kind named in `more`: valid on the wire, and under the cap. Every text at its wire limit in 3-byte characters
  // is not: that bound is the cap's, and the realistic ones here are what brands write.
  const SCRIPTS = ['a', 'é', '検', '😀'] as const
  const fitted = fc.record({ n: fc.integer({ min: 0, max: ITEMS_MAX }), ch: fc.constantFrom(...SCRIPTS), scale: fc.double({ min: 0, max: 2, noNaN: true }) })
  test.prop([fitted])('any count of items at up to twice real lengths, in any script, with every other kind in more, fits', ({ n, ch, scale }) => {
    const limit = (max: number) => (t: string) => {
      const len = Math.min(Math.round(t.length * scale), max)
      return ch.repeat(Math.floor(len / ch.length))
    }
    const one = item(t => t)
    const sized = {
      ...one, title: limit(120)(one.title) || 'x', sub: limit(200)(one.sub), costNote: limit(100)(one.costNote), next: limit(140)(one.next) || 'x',
      found: one.found.map(row => row.map(limit(WIRE_CELL_MAX))), sources: one.sources.map(src => ({ n: src.n, text: limit(WIRE_SOURCE_TEXT_MAX)(src.text) })),
    }
    const r = { ...full(t => limit(100)(t) || 'x'), items: KIND_KEYS.slice(0, n).map(key => ({ ...sized, key })), more: KIND_KEYS.slice(n) }
    expect(MorningCheckWireResultSchema.safeParse(r).success).toBe(true)
    expect(bytes(r)).toBeLessThan(STRUCTURED_OUTPUT_MAX_BYTES)
  })

  it('the other scripts do take more bytes: the test measures bytes, not characters', () => {
    expect(bytes(full(accented))).toBeGreaterThan(bytes(full(t => t)) * 1.15)
    expect(bytes(full(cjk))).toBeGreaterThan(bytes(full(t => t)) * 1.5)
  })
})
