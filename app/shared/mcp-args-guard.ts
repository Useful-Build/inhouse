// The checks on a connected tool's write arguments. Shared so the product's schema and egress
// (server/outbox/operations/mcp-tool-call.ts, server/egress/actions.ts) and the hub's gateway (hub/outbox-entry/gateway.ts)
// hold the same caps and refuse the same things. No imports: the hub bundles this file. Every walk is iterative, so a
// deeply nested body never overflows the call stack, and every check runs on the raw input: zod's record drops an own
// `__proto__` key, so a check on a parsed result can't see what was sent.

/**
 * The caps on one call's arguments: 256 KB of JSON (UTF-8), 16 levels and 5,000 values (a page, a campaign's HTML, a
 * batch of records). Levels: each argument's value is
 * level 1 and every nesting adds one, its leaves included (`{ a: { b: 1 } }` is 2 levels). A value is a leaf, or an
 * empty object or list. `keyBytes`: the longest field name, in UTF-8 bytes. `cardBytes`: the card's lines together
 * (`cardLines`), in UTF-8 bytes, a backstop: each line repeats the names above its value, so short JSON with long names
 * could otherwise make a card many times its size. 512 KB keeps a card's row (its lines, escaped once more, and the
 * arguments) well inside D1's 2 MB row.
 */
export const MCP_ARGS_CAPS = { bytes: 256 * 1024, levels: 16, values: 5_000, keyBytes: 128, cardBytes: 512 * 1024 } as const

/** Why arguments are refused: each names one thing that is truly in them (or one cap they truly pass). */
export type McpArgsRefusal =
  | McpArgsCap
  | 'reserved_keys'
  /** A character that turns text around (bidi controls), so a card could read in another order than what is sent. */
  | 'direction_chars'
  /** A Unicode tag character (U+E0000 to U+E007F): invisible, and able to carry hidden text. */
  | 'tag_chars'
  /**
   * Any other invisible character (`\p{Cf}` and the default-ignorable ones: a zero-width space, a soft hyphen, a byte
   * order mark, a variation selector, a Hangul filler and similar).
   */
  | 'format_chars'
  /** Half of a character (a lone UTF-16 surrogate): no card can show it as the bytes the tool would get. */
  | 'broken_text'
  /** A control character other than a line break, a tab or a CRLF pair (a lone carriage return is refused), or a line or paragraph separator (U+2028, U+2029). */
  | 'control_chars'
  /** A run of 8 or more combining marks on one letter: they pile up over the text around them. */
  | 'stacked_marks'
  /** One of the two joiners or an emoji style selector in a field name: names hold no invisible characters. */
  | 'joiner_in_name'

/** The caps' own refusals. */
export type McpArgsCap = 'levels' | 'bytes' | 'key_bytes' | 'values' | 'card_bytes'
export const isCapRefusal = (why: McpArgsRefusal): why is McpArgsCap => why === 'levels' || why === 'bytes' || why === 'key_bytes' || why === 'values' || why === 'card_bytes'

/** The two joiners (U+200C zero width non-joiner, U+200D zero width joiner): Persian, Arabic, Hindi and emoji need them. */
export const JOINER = /[\u200C\u200D]/u
/**
 * The invisible characters a value may hold: the two joiners and the two emoji style selectors (U+FE0E text style,
 * U+FE0F emoji style, as in "❤️"). Never in a field name. Each one only joins or styles the character before it.
 */
export const ALLOWED_INVISIBLE = /[\u200C\u200D\uFE0E\uFE0F]/u
/** The same, global: to read a value without them (the card's look-alike check, the leak check's extra form). */
export const ALLOWED_INVISIBLE_ALL = /[\u200C\u200D\uFE0E\uFE0F]/gu
/** The bidi controls: the embeddings and overrides, the isolates, and the three marks. */
const DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u
const TAG = /[\u{E0000}-\u{E007F}]/u
/**
 * Every invisible character: the format characters (`\p{Cf}`) and the default-ignorable ones, which a font draws as
 * nothing (variation selectors and their supplement U+E0100 to U+E01EF, U+034F, the Hangul fillers, the Mongolian free
 * variation selectors, and the unassigned ones kept for the same use).
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu
/** A lone surrogate: in a `u` regex each one reads as its own code point, of category Cs (a pair reads as one character). */
const LONE_SURROGATE = /\p{Cs}/u
/** Control characters but the line break, the tab and a carriage return that starts a CRLF (a lone one is refused), and the line and paragraph separators. */
const CONTROL = /[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u2028\u2029]|\r(?!\n)/u
/** 8 or more combining marks in a row. */
const STACKED_MARKS = /[\p{Mn}\p{Me}]{8,}/u

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * The deepest level of any argument value (as `MCP_ARGS_CAPS` counts), how many values, and the longest field name in
 * UTF-8 bytes, stopping once past `levels`.
 */
function shape(args: Record<string, unknown>): { deepest: number; values: number; longestKey: number } {
  const enc = new TextEncoder()
  let deepest = 0
  let values = 0
  let longestKey = 0
  const key = (k: string) => { longestKey = Math.max(longestKey, enc.encode(k).byteLength) }
  const stack: [unknown, number][] = []
  for (const [k, v] of Object.entries(args)) { key(k); stack.push([v, 1]) }
  while (stack.length > 0) {
    const [v, level] = stack.pop()!
    if (level > deepest) deepest = level
    if (deepest > MCP_ARGS_CAPS.levels) return { deepest, values, longestKey }
    if (Array.isArray(v)) {
      if (v.length === 0) values += 1
      for (const x of v) stack.push([x, level + 1])
    } else if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>)
      if (entries.length === 0) values += 1
      for (const [k, x] of entries) { key(k); stack.push([x, level + 1]) }
    } else values += 1
  }
  return { deepest, values, longestKey }
}

/** The JSON's size in UTF-8 bytes. Key order changes nothing, so this is the size of the canonical JSON too. */
export const argsBytes = (args: Record<string, unknown>): number => new TextEncoder().encode(JSON.stringify(args)).byteLength

/** A key as a path step: plain names as `.name`, anything else quoted (`["a b"]`), so no key can look like another line. */
const step = (k: string, first: boolean) => (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(k) ? `${first ? '' : '.'}${k}` : `[${JSON.stringify(k)}]`)

/**
 * Every argument as one line of the card, `name: value`, in the arguments' own order: strings, numbers, true, false and
 * null as JSON (so a string with a line break stays one line), an empty object or list as `{}` or `[]`. Nothing is cut
 * or stripped. Recursive: call it only on arguments within `MCP_ARGS_CAPS.levels` (`argsOverCaps` checks that first).
 * `wrapper`: an argument that only holds the call's own inputs, so its name says nothing to a person and is left off
 * theirs ("amount", not "parameters.amount"). It stays when one of them shares a name with an argument beside it, so two
 * lines never read alike.
 */
export function cardLines(args: Record<string, unknown>, wrapper?: string): string[] {
  const out: string[] = []
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) {
      if (v.length === 0) out.push(`${path}: []`)
      v.forEach((x, i) => walk(x, `${path}[${i}]`))
    } else if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>)
      if (entries.length === 0) out.push(`${path}: {}`)
      for (const [k, x] of entries) walk(x, `${path}${step(k, false)}`)
    } else out.push(`${path}: ${JSON.stringify(v)}`)
  }
  for (const [k, v] of Object.entries(args)) {
    const inner = k === wrapper && v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v as Record<string, unknown>) : []
    if (inner.length > 0 && !inner.some(([name]) => Object.hasOwn(args, name))) for (const [name, x] of inner) walk(x, step(name, true))
    else walk(v, step(k, true))
  }
  return out
}

/** The card's lines together in UTF-8 bytes (one line break between two lines). */
export const cardBytes = (args: Record<string, unknown>): number => {
  const lines = cardLines(args)
  return new TextEncoder().encode(lines.join('\n')).byteLength
}

/**
 * Why arguments are over the caps, or null. The depth is bounded first, iteratively, before `JSON.stringify` (which
 * recurses), so a body nested thousands deep is refused `levels`, never a stack overflow. The card's size comes last,
 * once the names are short and the values few, so the lines it builds stay small.
 */
export function argsOverCaps(args: Record<string, unknown>): McpArgsCap | null {
  const s = shape(args)
  if (s.deepest > MCP_ARGS_CAPS.levels) return 'levels'
  if (argsBytes(args) > MCP_ARGS_CAPS.bytes) return 'bytes'
  if (s.longestKey > MCP_ARGS_CAPS.keyBytes) return 'key_bytes'
  if (s.values > MCP_ARGS_CAPS.values) return 'values'
  if (cardBytes(args) > MCP_ARGS_CAPS.cardBytes) return 'card_bytes'
  return null
}

/** Every string in the arguments and every field name (`name`), at any depth, in no set order. */
function* textsOf(args: unknown): Generator<{ text: string; name: boolean }> {
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v === 'string') yield { text: v, name: false }
    else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        yield { text: k, name: true }
        stack.push(val)
      }
    }
  }
}

/** True when any object key at any depth is `__proto__`, `constructor` or `prototype`. Run on the raw input. */
export function argsHaveReservedKeys(args: unknown): boolean {
  for (const { text, name } of textsOf(args)) if (name && RESERVED_KEYS.has(text)) return true
  return false
}

/** True when the text holds an invisible character other than the allowed ones (`ALLOWED_INVISIBLE`). */
const otherInvisible = (s: string): boolean => (s.match(INVISIBLE) ?? []).some(c => !ALLOWED_INVISIBLE.test(c))

/** The character rules' refusals, in the order they're given when several are true. */
export type McpArgsCharProblem = 'direction_chars' | 'tag_chars' | 'broken_text' | 'control_chars' | 'format_chars' | 'stacked_marks' | 'joiner_in_name'
const CHAR_ORDER: readonly McpArgsCharProblem[] = ['direction_chars', 'tag_chars', 'broken_text', 'control_chars', 'format_chars', 'stacked_marks', 'joiner_in_name']

/**
 * The character rule, or null when it passes. Allowed: every character but the invisible ones (`\p{Cf}` and the
 * default-ignorable ones), the controls but a line break, a tab and a CRLF pair, U+2028 and U+2029, a lone surrogate and a run of 8 or
 * more combining marks; and the two joiners and two emoji style selectors in values (never in names). Refused, in this
 * order when several are there: a direction control, a tag character, a lone surrogate, a control character, any other
 * invisible character, stacked marks, an allowed invisible character in a field name. Nothing is ever stripped: what
 * passes is sent as it is, and the card can show every character of it truly.
 */
export function argsCharProblem(args: unknown): McpArgsCharProblem | null {
  const found = new Set<McpArgsCharProblem>()
  for (const { text, name } of textsOf(args)) {
    if (DIRECTION.test(text)) found.add('direction_chars')
    if (TAG.test(text)) found.add('tag_chars')
    if (LONE_SURROGATE.test(text)) found.add('broken_text')
    if (CONTROL.test(text)) found.add('control_chars')
    if (otherInvisible(text)) found.add('format_chars')
    // A joiner between marks keeps them on one character, so they are counted with the joiners left out too.
    if (STACKED_MARKS.test(text) || STACKED_MARKS.test(text.replace(/[\u200C\u200D]/gu, ''))) found.add('stacked_marks')
    if (name && ALLOWED_INVISIBLE.test(text)) found.add('joiner_in_name')
  }
  return CHAR_ORDER.find(w => found.has(w)) ?? null
}

/** True when the character rule refuses the arguments (`argsCharProblem`). */
export const argsHaveFormatChars = (args: unknown): boolean => argsCharProblem(args) !== null

/** True when any string value (never a name) holds one of the two joiners: the card says so in a note. */
export function argsHaveJoiners(args: unknown): boolean {
  for (const { text, name } of textsOf(args)) if (!name && JOINER.test(text)) return true
  return false
}

/**
 * Every rule at once: the first reason the arguments are refused, or null when they may go on a card and out exactly as
 * they are. The order: the caps (levels first, so nothing recurses into a deep body), the reserved keys, the characters.
 */
export function mcpArgsRefusal(args: Record<string, unknown>): McpArgsRefusal | null {
  return argsOverCaps(args) ?? (argsHaveReservedKeys(args) ? 'reserved_keys' : null) ?? argsCharProblem(args)
}
