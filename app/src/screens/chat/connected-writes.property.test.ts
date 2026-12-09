// S-39: a connected tool's write arguments, whatever they are. Every input either passes every rule and goes on the card and
// out exactly as it came, or is refused with a reason that is true of it. Ways it could fail, written down first:
//  1. arguments within the caps, with no forbidden character or key, are refused (or the schema and the egress disagree);
//  2. a refusal names a reason the arguments don't have (a cap they don't pass, a character they don't hold);
//  3. arguments past a cap (a field name over 128 bytes, or a card over 512 KB, included), or holding a direction control,
//     a tag character, another invisible character (format or default-ignorable), a control character but a line break or a
//     tab, U+2028 or U+2029, a lone surrogate, 8 or more combining marks in a row, a joiner or emoji style selector in a
//     name, or a reserved key, pass;
//  4. what passes isn't what the card shows: the card's lines don't give back the very same JSON, a value is cut or
//     stripped, a joiner is escaped or dropped on the card's rows, or the joiner note is wrong;
//  5. the refusal words don't say the true reason and its limit (the egress's own words: server/egress/mcp-writes.test.ts).
// The oracle below is written apart from the code it checks (recursive, per code point), so the two can't share a mistake.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { argumentLines, MCP_ARGS_CAPS, MCP_CARD, mcpArgsRefusal, McpCallArgsSchema } from '../../../server/outbox/operations/mcp-tool-call'
import type { McpArgsRefusal } from '../../../shared/mcp-args-guard'
import { invalidArgsText } from '../../../server/outbox/invalid-args-words'
import { argRows, hasJoiners, visible } from './unreviewed'

const cp = (n: number) => String.fromCodePoint(n)
const ZWNJ = cp(0x200c)
const ZWJ = cp(0x200d)
/** What a value may hold that a name may not: the two joiners and the two emoji style selectors. */
const ALLOWED = [0x200c, 0x200d, 0xfe0e, 0xfe0f]
const DIRECTION = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
const TAGS = [0xe0001, 0xe0020, 0xe0041, 0xe007f]
/** Format characters (`\p{Cf}`) that are neither joiners, direction controls nor tags. */
const OTHER_FORMAT = [0x00ad, 0x0600, 0x070f, 0x200b, 0x2060, 0x2061, 0x2064, 0xfeff, 0xfff9, 0x1d173]
/**
 * Default-ignorable characters that aren't `\p{Cf}` (PR 911 review round 1): the combining grapheme joiner, the Hangul
 * fillers, the Mongolian free variation selectors, variation selectors and their supplement, and unassigned ones.
 */
const IGNORABLE = [0x034f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x180b, 0x180f, 0xfe00, 0xfe0d, 0xe0100, 0xe0141, 0xe01ef, 0xe0fff, 0x2065]
/** Control characters but the line break and the tab, and the line and paragraph separators. */
const CONTROLS = [0x00, 0x07, 0x0d, 0x1b, 0x7f, 0x85, 0x9f, 0x2028, 0x2029]
const LONE = ['\ud800', '\udbff', '\udc00', '\udfff']
const MARK = '\u0301'
const RESERVED = ['__proto__', 'constructor', 'prototype']

// ---- the oracle ----
const points = (s: string) => [...s].map(c => c.codePointAt(0)!)
const isInvisible = (n: number) => /^[\p{Cf}\p{Default_Ignorable_Code_Point}]$/u.test(cp(n))
const isMark = (n: number) => /^[\p{Mn}\p{Me}]$/u.test(cp(n))
const utf8 = (s: string) => new TextEncoder().encode(s).length
type Facts = {
  deepest: number; values: number; bytes: number; longestKey: number; cardBytes: number; reserved: boolean; direction: boolean; tag: boolean; format: boolean
  broken: boolean; control: boolean; marks: boolean; joinerName: boolean; joinerValue: boolean
}
/** The card's lines, by a writer kept here: a plain name as `.name` (`name` first), any other in `["…"]`, a list item as `[i]`. */
function linesOf(args: Record<string, unknown>): string[] {
  const out: string[] = []
  const stepOf = (k: string, first: boolean) => (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(k) ? (first ? k : `.${k}`) : `[${JSON.stringify(k)}]`)
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) { if (v.length === 0) out.push(`${path}: []`); v.forEach((x, i) => walk(x, `${path}[${i}]`)); return }
    if (v !== null && typeof v === 'object') { const ks = Object.keys(v); if (ks.length === 0) out.push(`${path}: {}`); for (const k of ks) walk((v as Record<string, unknown>)[k], path + stepOf(k, false)); return }
    out.push(`${path}: ${JSON.stringify(v)}`)
  }
  for (const k of Object.keys(args)) walk(args[k], stepOf(k, true))
  return out
}
function factsOf(args: Record<string, unknown>): Facts {
  const f: Facts = {
    deepest: 0, values: 0, bytes: utf8(JSON.stringify(args)), longestKey: 0, cardBytes: 0, reserved: false, direction: false, tag: false, format: false,
    broken: false, control: false, marks: false, joinerName: false, joinerValue: false,
  }
  const text = (s: string, name: boolean) => {
    let run = 0
    const pts = points(s)
    for (const [i, n] of pts.entries()) {
      run = isMark(n) ? run + 1 : 0
      if (run >= 8) f.marks = true
      if (n >= 0xd800 && n <= 0xdfff) f.broken = true
      else if ((n === 0x0d && pts[i + 1] !== 0x0a) || (n < 0x20 && n !== 0x0a && n !== 0x09 && n !== 0x0d) || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029) f.control = true
      else if (DIRECTION.includes(n)) f.direction = true
      else if (n >= 0xe0000 && n <= 0xe007f) f.tag = true
      else if (ALLOWED.includes(n)) { if (name) f.joinerName = true; else if (n === 0x200c || n === 0x200d) f.joinerValue = true }
      else if (isInvisible(n)) f.format = true
    }
    if (name) f.longestKey = Math.max(f.longestKey, utf8(s))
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
  if (f.deepest <= MCP_ARGS_CAPS.levels) f.cardBytes = utf8(linesOf(args).join('\n'))
  return f
}
const isTrue = (why: McpArgsRefusal, f: Facts): boolean => ({
  levels: f.deepest > MCP_ARGS_CAPS.levels,
  bytes: f.bytes > MCP_ARGS_CAPS.bytes,
  values: f.values > MCP_ARGS_CAPS.values,
  key_bytes: f.longestKey > MCP_ARGS_CAPS.keyBytes,
  card_bytes: f.cardBytes > MCP_ARGS_CAPS.cardBytes,
  reserved_keys: f.reserved,
  direction_chars: f.direction,
  tag_chars: f.tag,
  format_chars: f.format,
  broken_text: f.broken,
  control_chars: f.control,
  stacked_marks: f.marks,
  joiner_in_name: f.joinerName,
})[why]
const REASONS = ['levels', 'bytes', 'key_bytes', 'values', 'card_bytes', 'reserved_keys', 'direction_chars', 'tag_chars', 'format_chars', 'broken_text', 'control_chars', 'stacked_marks', 'joiner_in_name'] as const
const anyBroken = (f: Facts) => REASONS.some(w => isTrue(w, f))

/** The card's lines read back into arguments, by a reader written here (paths: `a`, `.b`, `[0]`, `["any key"]`). */
function fromLines(lines: readonly string[]): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  if (lines.length === 1 && lines[0] === MCP_CARD.noArguments) return root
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
const plainChar = fc.constantFrom('a', 'Z', ' ', '7', 'é', 'ش', 'ی', 'म', '日', '🚀', '❤️', '\n', '\r\n', '\t', '"', '\\', ':', '[', '.', `x${MARK.repeat(7)}`)
const specialChar = fc.constantFrom(ZWNJ, ZWJ, cp(0xfe0e), cp(0xfe0f), ...DIRECTION.map(cp), ...TAGS.map(cp), ...OTHER_FORMAT.map(cp), ...IGNORABLE.map(cp), ...CONTROLS.map(cp), ...LONE, MARK.repeat(8))
/** Text that mostly has no special character, sometimes one or two, sometimes a long run (up to past the byte cap). */
const text = fc.oneof(
  { weight: 6, arbitrary: fc.array(plainChar, { maxLength: 12 }).map(a => a.join('')) },
  { weight: 3, arbitrary: fc.tuple(fc.array(plainChar, { maxLength: 6 }), specialChar, fc.array(plainChar, { maxLength: 6 })).map(([a, s, b]) => `${a.join('')}${s}${b.join('')}`) },
  { weight: 1, arbitrary: fc.tuple(fc.constantFrom('x', 'ش', '🚀', `ی${ZWNJ}`), fc.integer({ min: 1000, max: 12_000 })).map(([s, n]) => s.repeat(n)) },
)
const key = fc.oneof(
  { weight: 8, arbitrary: fc.constantFrom('title', 'body', 'ticket_id', 'a b', 'x.y', 'k[0]', '', 'نام') },
  { weight: 2, arbitrary: text.filter(t => t.length < 20) },
  { weight: 1, arbitrary: fc.constantFrom(...RESERVED) },
  // Long names, at and past the 128-byte cap (a Persian letter is 2 bytes).
  { weight: 1, arbitrary: fc.constantFrom('k'.repeat(128), 'k'.repeat(129), 'ش'.repeat(64), 'ش'.repeat(65), 'n'.repeat(100)) },
)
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

/** `depth` nested 128-byte names over 1,200 values, each named with 128 bytes: the card repeats the names on every line. */
function chain(depth: number): Record<string, unknown> {
  const name = (k: number, c: string) => `${k}${c.repeat(128 - String(k).length)}`
  let v: Record<string, unknown> = Object.fromEntries(Array.from({ length: 1200 }, (_, j) => [name(j, 'v'), 1]))
  for (let d = depth - 1; d >= 0; d--) v = { [name(d, 'n')]: v }
  return v
}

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
    if (Object.keys(args).length === 0) { expect(lines).toEqual([MCP_CARD.noArguments]); return }
    // The rows a person reads: every value, whole; a joiner shown as it is; the note exactly when a value holds one.
    const rows = argRows(lines)
    expect(rows).not.toBeNull()
    expect(rows!.length).toBe(lines.length)
    const strings: string[] = []
    const walk = (v: unknown) => { if (typeof v === 'string') strings.push(v); else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk) }
    walk(args)
    const shown = rows!.map(r => r.value).join('\n')
    // Nothing that passes is escaped on the card: every character it holds is one the card shows as it is.
    for (const s of strings) expect(visible(s)).toBe(s)
    const joiners = (s: string) => points(s).filter(n => n === 0x200c || n === 0x200d).length
    expect(joiners(shown)).toBe(strings.reduce((n, s) => n + joiners(s), 0))
    expect(hasJoiners(lines)).toBe(f.joinerValue)
  })

  test.prop([fc.constantFrom(...DIRECTION, ...TAGS, ...OTHER_FORMAT, ...IGNORABLE, ...CONTROLS), fc.constantFrom<'key' | 'value'>('key', 'value'), fc.integer({ min: 0, max: 6 })])(
    'any invisible or control character but the four allowed ones is refused, in a name or a value, at any depth, for its own reason', (n, where, depth) => {
      let v: unknown = where === 'value' ? `a${cp(n)}b` : { [`k${cp(n)}`]: 1 }
      for (let k = 0; k < depth; k++) v = k % 2 ? [v] : { n: v }
      const args = { x: v }
      const why = mcpArgsRefusal(args)
      expect(why).toBe(CONTROLS.includes(n) ? 'control_chars' : DIRECTION.includes(n) ? 'direction_chars' : n >= 0xe0000 && n <= 0xe007f ? 'tag_chars' : 'format_chars')
    },
  )

  test.prop([fc.constantFrom(...ALLOWED), fc.integer({ min: 0, max: 6 })])(
    'a joiner or an emoji style selector passes in a value and is refused in a name, at any depth', (n, depth) => {
      const wrap = (x: unknown) => { let v = x; for (let k = 0; k < depth; k++) v = k % 2 ? [v] : { n: v }; return v }
      expect(mcpArgsRefusal({ x: wrap(`a${cp(n)}b`) })).toBeNull()
      expect(mcpArgsRefusal({ x: wrap({ [`k${cp(n)}`]: 1 }) })).toBe('joiner_in_name')
    },
  )
})

describe('S-39: the caps at their edges, and the words for each refusal', () => {
  it('256 KB, 16 levels and 5,000 values pass; one more of any is refused for that reason', () => {
    expect(MCP_ARGS_CAPS).toEqual({ bytes: 256 * 1024, levels: 16, values: 5_000, keyBytes: 128, cardBytes: 512 * 1024 })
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
    expect(invalidArgsText(issues({ t: 'x'.repeat(MCP_ARGS_CAPS.bytes) }))).toContain('arguments is over 256 KB')
    expect(invalidArgsText(issues({ list: Array.from({ length: 5_001 }, () => 1) }))).toContain('more than 5000 values')
    expect(invalidArgsText(issues({ t: `a${cp(0x202e)}b` }))).toContain('text-direction character')
    expect(invalidArgsText(issues({ t: `a${cp(0xe0041)}b` }))).toContain('tag character')
    expect(invalidArgsText(issues({ t: `a${cp(0x00ad)}b` }))).toContain('invisible formatting character')
    expect(invalidArgsText(issues({ [`k${ZWJ}`]: 1 }))).toContain('joiner character')
    expect(invalidArgsText(issues(JSON.parse('{"__proto__":1}') as Record<string, unknown>))).toContain('__proto__, constructor or prototype')
    expect(invalidArgsText(issues({ ['k'.repeat(129)]: 1 }))).toContain('has a field name over 128 bytes')
    expect(invalidArgsText(issues({ t: 'a\ud800' }))).toContain('half of a character')
    expect(invalidArgsText(issues({ t: 'a\rb' }))).toContain('control character')
    expect(invalidArgsText(issues({ t: `e${MARK.repeat(8)}` }))).toContain('8 or more combining marks')
    expect(invalidArgsText(issues({ [`k${cp(0xfe0f)}`]: 1 }))).toContain('emoji style selector')
    expect(invalidArgsText(issues(chain(7)))).toContain('approval card over 512 KB')
  })
})

describe('PR 911 review round 1: what hid on the card, or blew it up, is refused for its true reason', () => {
  it('the reviewers\' repros: a variation selector supplement pair and a combining grapheme joiner', () => {
    expect(mcpArgsRefusal(JSON.parse('{"note":"Approve\\udb40\\udd41\\udb40\\udd42"}') as Record<string, unknown>)).toBe('format_chars')
    expect(mcpArgsRefusal({ note: `Approve${cp(0xe0141)}${cp(0xe0142)}` })).toBe('format_chars')
    expect(mcpArgsRefusal({ ok: 'Yes\u034f' })).toBe('format_chars')
    for (const n of [0x115f, 0x1160, 0x3164, 0xffa0, 0x180b, 0x180c, 0x180d, 0x180f]) expect(mcpArgsRefusal({ t: `a${cp(n)}` }), n.toString(16)).toBe('format_chars')
  })

  it('emoji keep their style selectors and joiners; a flag made of tag characters is refused', () => {
    expect(mcpArgsRefusal({ t: '❤️ ☺︎ 👩\u200d💻 می\u200cخواهم' })).toBeNull()
    // England's flag: a black flag and tag characters (U+E0067 ... U+E007F).
    expect(mcpArgsRefusal({ t: '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}' })).toBe('tag_chars')
  })

  it('a lone surrogate is refused; a pair (an emoji) passes', () => {
    for (const t of ['\ud800', 'a\udc00b', '🚀'.slice(0, 1), `x${'🚀'.slice(1)}`]) expect(mcpArgsRefusal({ t }), JSON.stringify(t)).toBe('broken_text')
    expect(mcpArgsRefusal({ ['\udfff']: 1 })).toBe('broken_text')
    expect(mcpArgsRefusal({ t: '🚀' })).toBeNull()
  })

  it('controls but a line break and a tab are refused, and U+2028 and U+2029; a line break and a tab pass', () => {
    expect(mcpArgsRefusal({ t: 'a\nb\tc' })).toBeNull()
    for (const n of [0x00, 0x08, 0x0b, 0x0c, 0x0d, 0x1f, 0x7f, 0x80, 0x85, 0x9f, 0x2028, 0x2029]) expect(mcpArgsRefusal({ t: `x${cp(n)}y` }), n.toString(16)).toBe('control_chars')
  })

  it('a carriage return passes only as part of a CRLF; a lone one is refused, in a value or a name', () => {
    expect(mcpArgsRefusal({ t: 'a\r\nb\r\n\r\nc' })).toBeNull()
    for (const t of ['a\rb', 'a\r', '\r', 'a\r\r\nb', 'a\n\rb']) expect(mcpArgsRefusal({ t }), JSON.stringify(t)).toBe('control_chars')
    expect(mcpArgsRefusal({ ['a\rb']: 1 })).toBe('control_chars')
  })

  it('7 combining marks in a row pass; 8 are refused, in a value or a name', () => {
    expect(mcpArgsRefusal({ t: `e${MARK.repeat(7)} and o${MARK.repeat(7)}` })).toBeNull()
    expect(mcpArgsRefusal({ t: `e${MARK.repeat(8)}` })).toBe('stacked_marks')
    expect(mcpArgsRefusal({ t: `e${'\u0301\u0302\u20dd'.repeat(3)}` })).toBe('stacked_marks')
    expect(mcpArgsRefusal({ [`k${MARK.repeat(8)}`]: 1 })).toBe('stacked_marks')
  })

  it('a field name of 128 bytes passes; 129 is refused, counted in UTF-8 bytes', () => {
    expect(mcpArgsRefusal({ ['k'.repeat(128)]: 1 })).toBeNull()
    expect(mcpArgsRefusal({ ['k'.repeat(129)]: 1 })).toBe('key_bytes')
    expect(mcpArgsRefusal({ a: { ['ش'.repeat(64)]: 1 } })).toBeNull()
    expect(mcpArgsRefusal({ a: { ['ش'.repeat(65)]: 1 } })).toBe('key_bytes')
  })

  it('a 16,000-character name over 200 values (32 KB of JSON, 12.8 MB of card) is refused before any card is built', () => {
    const args = { ['k'.repeat(16_000)]: Array.from({ length: 199 }, () => 1) }
    expect(new TextEncoder().encode(JSON.stringify(args)).length).toBeLessThan(MCP_ARGS_CAPS.bytes)
    expect(mcpArgsRefusal(args)).toBe('key_bytes')
  })

  it('names within the cap, repeated on every line under them past 512 KB of card, are refused as the card\'s size', () => {
    // 7 nested 128-byte names over 1,200 values: about 160 KB of JSON, but each line repeats about 1 KB of names.
    const args = chain(7)
    expect(new TextEncoder().encode(JSON.stringify(args)).length).toBeLessThanOrEqual(MCP_ARGS_CAPS.bytes)
    expect(mcpArgsRefusal(args)).toBe('card_bytes')
    expect(new TextEncoder().encode(argumentLines(args).join('\n')).length).toBeGreaterThan(MCP_ARGS_CAPS.cardBytes)
    // Two nested names make a card within the cap.
    const flatter = chain(2)
    expect(new TextEncoder().encode(argumentLines(flatter).join('\n')).length).toBeLessThanOrEqual(MCP_ARGS_CAPS.cardBytes)
    expect(mcpArgsRefusal(flatter)).toBeNull()
  })
})
