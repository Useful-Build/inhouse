// S-39: a connected tool's write arguments, whatever they are. Every input either passes every rule and goes on the card and
// out exactly as it came, or is refused with a reason that is true of it. Ways it could fail, written down first:
//  1. arguments within the caps, with no forbidden character or key, are refused (or the schema and the egress disagree);
//  2. a refusal names a reason the arguments don't have (a cap they don't pass, a character they don't hold);
//  3. arguments past a cap, or holding a direction control, a tag character, another format character, a joiner in a name
//     or a reserved key, pass;
//  4. what passes isn't what the card shows: the card's lines don't give back the very same JSON, a value is cut or
//     stripped, a joiner is escaped or dropped on the card's rows, or the joiner note is wrong;
//  5. the refusal words don't say the true reason and its limit (the egress's own words: server/egress/mcp-writes.test.ts).
// The oracle below is written apart from the code it checks (recursive, per code point), so the two can't share a mistake.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { argumentLines, MCP_ARGS_CAPS, mcpArgsRefusal, McpCallArgsSchema } from '../../../server/outbox/operations/mcp-tool-call'
import type { McpArgsRefusal } from '../../../shared/mcp-args-guard'
import { invalidArgsText } from '../../../server/outbox/invalid-args-words'
import { argRows, hasJoiners, visible } from './unreviewed'

const cp = (n: number) => String.fromCodePoint(n)
const ZWNJ = cp(0x200c)
const ZWJ = cp(0x200d)
const DIRECTION = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
const TAGS = [0xe0001, 0xe0020, 0xe0041, 0xe007f]
/** Format characters (`\p{Cf}`) that are neither joiners, direction controls nor tags. */
const OTHER_FORMAT = [0x00ad, 0x0600, 0x070f, 0x200b, 0x2060, 0x2061, 0x2064, 0xfeff, 0xfff9, 0x1d173]
const RESERVED = ['__proto__', 'constructor', 'prototype']

// ---- the oracle ----
const points = (s: string) => [...s].map(c => c.codePointAt(0)!)
const isFormat = (n: number) => /^\p{Cf}$/u.test(cp(n))
type Facts = { deepest: number; values: number; bytes: number; reserved: boolean; direction: boolean; tag: boolean; format: boolean; joinerName: boolean; joinerValue: boolean }
function factsOf(args: Record<string, unknown>): Facts {
  const f: Facts = { deepest: 0, values: 0, bytes: new TextEncoder().encode(JSON.stringify(args)).length, reserved: false, direction: false, tag: false, format: false, joinerName: false, joinerValue: false }
  const text = (s: string, name: boolean) => {
    for (const n of points(s)) {
      if (DIRECTION.includes(n)) f.direction = true
      else if (n >= 0xe0000 && n <= 0xe007f) f.tag = true
      else if (n === 0x200c || n === 0x200d) { if (name) f.joinerName = true; else f.joinerValue = true }
      else if (isFormat(n)) f.format = true
    }
  }
  const walk = (v: unknown, level: number) => {
    f.deepest = Math.max(f.deepest, level)
    if (typeof v === 'string') { text(v, false); f.values++ }
    else if (Array.isArray(v)) { if (v.length === 0) f.values++; for (const x of v) walk(x, level + 1) }
    else if (v !== null && typeof v === 'object') {
      const keys = Object.keys(v)
      if (keys.length === 0) f.values++
      for (const k of keys) { if (RESERVED.includes(k)) f.reserved = true; text(k, true); walk((v as Record<string, unknown>)[k], level + 1) }
    } else f.values++
  }
  for (const k of Object.keys(args)) { if (RESERVED.includes(k)) f.reserved = true; text(k, true); walk(args[k], 1) }
  return f
}
const isTrue = (why: McpArgsRefusal, f: Facts): boolean => ({
  levels: f.deepest > MCP_ARGS_CAPS.levels,
  bytes: f.bytes > MCP_ARGS_CAPS.bytes,
  values: f.values > MCP_ARGS_CAPS.values,
  reserved_keys: f.reserved,
  direction_chars: f.direction,
  tag_chars: f.tag,
  format_chars: f.format,
  joiner_in_name: f.joinerName,
})[why]
const anyBroken = (f: Facts) => (['levels', 'bytes', 'values', 'reserved_keys', 'direction_chars', 'tag_chars', 'format_chars', 'joiner_in_name'] as const).some(w => isTrue(w, f))

/** The card's lines read back into arguments, by a reader written here (paths: `a`, `.b`, `[0]`, `["any key"]`). */
function fromLines(lines: readonly string[]): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  if (lines.length === 1 && lines[0] === 'No details.') return root
  for (const line of lines) {
    const steps: (string | number)[] = []
    let i = 0
    for (;;) {
      if (line.startsWith(': ', i)) break
      if (line[i] === '[' && line[i + 1] === '"') {
        let j = i + 2
        while (line[j] !== '"') j += line[j] === '\\' ? 2 : 1
        steps.push(JSON.parse(line.slice(i + 1, j + 1)) as string)
        i = j + 2
      } else if (line[i] === '[') {
        const j = line.indexOf(']', i)
        steps.push(Number(line.slice(i + 1, j)))
        i = j + 1
      } else {
        const m = /^\.?([A-Za-z_][A-Za-z0-9_-]{0,63})/.exec(line.slice(i))!
        steps.push(m[1]!)
        i += m[0].length
      }
    }
    const value = JSON.parse(line.slice(i + 2)) as unknown
    let at: Record<string | number, unknown> = root
    steps.forEach((s, k) => {
      if (k === steps.length - 1) { at[s] = value; return }
      at[s] ??= typeof steps[k + 1] === 'number' ? [] : {}
      at = at[s] as Record<string | number, unknown>
    })
  }
  return root
}

// ---- the inputs, built as JSON text and parsed, as a request body is (so `__proto__` is an own key) ----
const plainChar = fc.constantFrom('a', 'Z', ' ', '7', 'é', 'ش', 'ی', 'म', '日', '🚀', '\n', '"', '\\', ':', '[', '.', cp(0x07))
const specialChar = fc.constantFrom(ZWNJ, ZWJ, ...DIRECTION.map(cp), ...TAGS.map(cp), ...OTHER_FORMAT.map(cp))
/** Text that mostly has no special character, sometimes one or two, sometimes a long run (up to past the byte cap). */
const text = fc.oneof(
  { weight: 6, arbitrary: fc.array(plainChar, { maxLength: 12 }).map(a => a.join('')) },
  { weight: 3, arbitrary: fc.tuple(fc.array(plainChar, { maxLength: 6 }), specialChar, fc.array(plainChar, { maxLength: 6 })).map(([a, s, b]) => `${a.join('')}${s}${b.join('')}`) },
  { weight: 1, arbitrary: fc.tuple(fc.constantFrom('x', 'ش', '🚀', `ی${ZWNJ}`), fc.integer({ min: 1000, max: 12_000 })).map(([s, n]) => s.repeat(n)) },
)
const key = fc.oneof({ weight: 8, arbitrary: fc.constantFrom('title', 'body', 'ticket_id', 'a b', 'x.y', 'k[0]', '', 'نام') }, { weight: 2, arbitrary: text.filter(t => t.length < 20) }, { weight: 1, arbitrary: fc.constantFrom(...RESERVED) })
type Spec = { t: 'v'; json: string } | { t: 'a'; items: Spec[] } | { t: 'o'; entries: [string, Spec][] }
const spec: fc.Arbitrary<Spec> = fc.letrec<{ s: Spec }>(tie => ({
  s: fc.oneof(
    { depthSize: 'small', maxDepth: 4, withCrossShrink: true },
    fc.oneof(text.map(s => JSON.stringify(s)), fc.constantFrom('0', '-1', '4821', '1.5', 'true', 'false', 'null', '-0')).map(json => ({ t: 'v' as const, json })),
    fc.array(tie('s'), { maxLength: 4 }).map(items => ({ t: 'a' as const, items })),
    fc.array(fc.tuple(key, tie('s')), { maxLength: 4 }).map(entries => ({ t: 'o' as const, entries })),
  ),
})).s
/** Deep nesting and many values, past the caps now and then. */
const wrapped = fc.tuple(spec, fc.integer({ min: 0, max: 11 })).map(([s, n]) => { let x = s; for (let k = 0; k < n; k++) x = k % 2 ? { t: 'a', items: [x] } : { t: 'o', entries: [['n', x]] }; return x })
const many = fc.integer({ min: 0, max: 260 }).map((n): Spec => ({ t: 'a', items: Array.from({ length: n }, (_, k) => ({ t: 'v', json: String(k) })) }))
const toJson = (s: Spec): string => (s.t === 'v' ? s.json : s.t === 'a' ? `[${s.items.map(toJson).join(',')}]` : `{${s.entries.map(([k, v]) => `${JSON.stringify(k)}:${toJson(v)}`).join(',')}}`)
const argsArb = fc.array(fc.tuple(key, fc.oneof({ weight: 6, arbitrary: spec }, { weight: 2, arbitrary: wrapped }, { weight: 1, arbitrary: many })), { maxLength: 5 })
  .map(entries => JSON.parse(`{${entries.map(([k, v]) => `${JSON.stringify(k)}:${toJson(v)}`).join(',')}}`) as Record<string, unknown>)

const schemaOk = (args: Record<string, unknown>) => McpCallArgsSchema.safeParse({ connection: 'mcp:notes', tool: 'notes_write', arguments: args }).success

describe('S-39: whatever the arguments, they pass every rule and go out as shown, or are refused for a true reason', () => {
  test.prop([argsArb], { numRuns: 600 })('the verdict, against the oracle, the schema and the card', args => {
    const f = factsOf(args)
    const why = mcpArgsRefusal(args)
    expect(schemaOk(args)).toBe(why === null)
    if (why !== null) {
      expect(isTrue(why, f), `refused ${why}, but it isn't so`).toBe(true)
      return
    }
    expect(anyBroken(f), 'passed though a rule is broken').toBe(false)
    // What is sent is exactly what the card holds: its lines give back the same JSON, byte for byte, in the same order.
    const lines = argumentLines(args)
    expect(JSON.stringify(fromLines(lines))).toBe(JSON.stringify(args))
    // A call with no arguments says so in words (the card shows the line, not rows).
    if (Object.keys(args).length === 0) { expect(lines).toEqual(['No details.']); return }
    // The rows a person reads: every value, whole; a joiner shown as it is; the note exactly when a value holds one.
    const rows = argRows(lines)
    expect(rows).not.toBeNull()
    expect(rows!.length).toBe(lines.length)
    const strings: string[] = []
    const walk = (v: unknown) => { if (typeof v === 'string') strings.push(v); else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk) }
    walk(args)
    const shown = rows!.map(r => r.value).join('\n')
    for (const s of strings) if (!/[\p{Cc}\u2028\u2029]/u.test(s.replace(/[\n\t]/g, ''))) expect(visible(s)).toBe(s)
    const joiners = (s: string) => points(s).filter(n => n === 0x200c || n === 0x200d).length
    expect(joiners(shown)).toBe(strings.reduce((n, s) => n + joiners(s), 0))
    expect(hasJoiners(lines)).toBe(f.joinerValue)
  })

  test.prop([fc.constantFrom(...DIRECTION, ...TAGS, ...OTHER_FORMAT), fc.constantFrom<'key' | 'value'>('key', 'value'), fc.integer({ min: 0, max: 6 })])(
    'any format character but the joiners is refused, in a name or a value, at any depth, for its own reason', (n, where, depth) => {
      let v: unknown = where === 'value' ? `a${cp(n)}b` : { [`k${cp(n)}`]: 1 }
      for (let k = 0; k < depth; k++) v = k % 2 ? [v] : { n: v }
      const args = { x: v }
      const why = mcpArgsRefusal(args)
      expect(why).toBe(DIRECTION.includes(n) ? 'direction_chars' : n >= 0xe0000 ? 'tag_chars' : 'format_chars')
    },
  )
})

describe('S-39: the caps at their edges, and the words for each refusal', () => {
  it('32 KB, 8 levels and 200 values pass; one more of any is refused for that reason', () => {
    expect(MCP_ARGS_CAPS).toEqual({ bytes: 32 * 1024, levels: 8, values: 200 })
    // `{"t":"…"}`: 8 bytes of JSON around the text.
    expect(mcpArgsRefusal({ t: 'x'.repeat(MCP_ARGS_CAPS.bytes - 8) })).toBeNull()
    expect(mcpArgsRefusal({ t: 'x'.repeat(MCP_ARGS_CAPS.bytes - 7) })).toBe('bytes')
    // A Persian letter is 2 bytes in UTF-8: the cap counts bytes, not characters.
    expect(mcpArgsRefusal({ t: 'ش'.repeat((MCP_ARGS_CAPS.bytes - 8) / 2) })).toBeNull()
    expect(mcpArgsRefusal({ t: `${'ش'.repeat((MCP_ARGS_CAPS.bytes - 8) / 2)}x` })).toBe('bytes')
    const nest = (d: number): unknown => (d === 0 ? 1 : { a: nest(d - 1) })
    expect(mcpArgsRefusal({ a: nest(MCP_ARGS_CAPS.levels - 1) })).toBeNull()
    expect(mcpArgsRefusal({ a: nest(MCP_ARGS_CAPS.levels) })).toBe('levels')
    const values = (n: number) => ({ list: Array.from({ length: n }, (_, k) => k) })
    expect(mcpArgsRefusal(values(MCP_ARGS_CAPS.values))).toBeNull()
    expect(mcpArgsRefusal(values(MCP_ARGS_CAPS.values + 1))).toBe('values')
  })

  it('a 5,000-word doc with Persian and emoji joiners passes, and its card gives back every byte', () => {
    const doc = Array.from({ length: 5000 }, (_, k) => (k % 50 === 0 ? `می${ZWNJ}خواهم` : k % 77 === 0 ? `👩${ZWJ}💻` : 'word')).join(' ')
    const args = { title: 'Launch notes', body: doc }
    expect(new TextEncoder().encode(JSON.stringify(args)).length).toBeGreaterThan(24 * 1024)
    expect(mcpArgsRefusal(args)).toBeNull()
    expect(JSON.stringify(fromLines(argumentLines(args)))).toBe(JSON.stringify(args))
  })

  it('the schema\'s words (an outbox request that skipped the egress) say the same reason and limit', () => {
    const issues = (args: Record<string, unknown>) => McpCallArgsSchema.safeParse({ connection: 'mcp:notes', tool: 'notes_write', arguments: args }).error!.issues
    expect(invalidArgsText(issues({ t: 'x'.repeat(MCP_ARGS_CAPS.bytes) }))).toContain('arguments is over 32 KB')
    expect(invalidArgsText(issues({ list: Array.from({ length: 201 }, () => 1) }))).toContain('more than 200 values')
    expect(invalidArgsText(issues({ t: `a${cp(0x202e)}b` }))).toContain('text-direction character')
    expect(invalidArgsText(issues({ t: `a${cp(0xe0041)}b` }))).toContain('tag character')
    expect(invalidArgsText(issues({ t: `a${cp(0x00ad)}b` }))).toContain('invisible formatting character')
    expect(invalidArgsText(issues({ [`k${ZWJ}`]: 1 }))).toContain('joiner character')
    expect(invalidArgsText(issues(JSON.parse('{"__proto__":1}') as Record<string, unknown>))).toContain('__proto__, constructor or prototype')
  })
})
