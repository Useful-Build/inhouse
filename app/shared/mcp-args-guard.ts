// The checks on a connected tool's write arguments (Stage 2 A5 L3, S-39). Shared so the product's schema and egress
// (server/outbox/operations/mcp-tool-call.ts, server/egress/actions.ts) and the hub's gateway (hub/outbox-entry/gateway.ts)
// hold the same caps and refuse the same things. No imports: the hub bundles this file. Every walk is iterative, so a
// deeply nested body never overflows the call stack, and every check runs on the raw input: zod's record drops an own
// `__proto__` key, so a check on a parsed result can't see what was sent.

/**
 * S-39's caps on one call's arguments: 32 KB of JSON (UTF-8), 8 levels and 200 values. Levels: each argument's value is
 * level 1 and every nesting adds one, its leaves included (`{ a: { b: 1 } }` is 2 levels). A value is a leaf, or an
 * empty object or list.
 */
export const MCP_ARGS_CAPS = { bytes: 32 * 1024, levels: 8, values: 200 } as const

/** Why arguments are refused: each names one thing that is truly in them (or one cap they truly pass). */
export type McpArgsRefusal =
  | 'levels' | 'bytes' | 'values'
  | 'reserved_keys'
  /** A character that turns text around (bidi controls), so a card could read in another order than what is sent. */
  | 'direction_chars'
  /** A Unicode tag character (U+E0000 to U+E007F): invisible, and able to carry hidden text. */
  | 'tag_chars'
  /** Any other invisible format character (`\p{Cf}`: a zero-width space, a soft hyphen, a byte order mark and similar). */
  | 'format_chars'
  /** One of the two joiners in a field name: names are compared and shown as names, so they hold no invisible characters. */
  | 'joiner_in_name'

/** The two joiners (U+200C zero width non-joiner, U+200D zero width joiner): Persian, Arabic, Hindi and emoji need them. */
export const JOINER = /[\u200C\u200D]/u
/** The bidi controls: the embeddings and overrides, the isolates, and the three marks. */
const DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u
const TAG = /[\u{E0000}-\u{E007F}]/u
const FORMAT = /\p{Cf}/gu

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/** The deepest level of any argument value (as `MCP_ARGS_CAPS` counts) and how many values, stopping once past `levels`. */
function shape(args: Record<string, unknown>): { deepest: number; values: number } {
  let deepest = 0
  let values = 0
  const stack: [unknown, number][] = Object.values(args).map(v => [v, 1])
  while (stack.length > 0) {
    const [v, level] = stack.pop()!
    if (level > deepest) deepest = level
    if (deepest > MCP_ARGS_CAPS.levels) return { deepest, values }
    if (v !== null && typeof v === 'object') {
      const kids = Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)
      if (kids.length === 0) values += 1
      for (const k of kids) stack.push([k, level + 1])
    } else values += 1
  }
  return { deepest, values }
}

/** The JSON's size in UTF-8 bytes. Key order changes nothing, so this is the size of the canonical JSON too. */
export const argsBytes = (args: Record<string, unknown>): number => new TextEncoder().encode(JSON.stringify(args)).byteLength

/**
 * Why arguments are over the caps, or null. The depth is bounded first, iteratively, before `JSON.stringify` (which
 * recurses), so a body nested thousands deep is refused `levels`, never a stack overflow.
 */
export function argsOverCaps(args: Record<string, unknown>): 'bytes' | 'levels' | 'values' | null {
  const s = shape(args)
  if (s.deepest > MCP_ARGS_CAPS.levels) return 'levels'
  if (argsBytes(args) > MCP_ARGS_CAPS.bytes) return 'bytes'
  if (s.values > MCP_ARGS_CAPS.values) return 'values'
  return null
}

/** True when any object key at any depth is `__proto__`, `constructor` or `prototype`. Run on the raw input. */
export function argsHaveReservedKeys(args: unknown): boolean {
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (RESERVED_KEYS.has(k)) return true
        stack.push(val)
      }
    }
  }
  return false
}

/** True when the text holds a format character other than the two joiners. */
const otherFormat = (s: string): boolean => (s.match(FORMAT) ?? []).some(c => !JOINER.test(c))

/**
 * The character rule, or null when it passes. Allowed: every character but the format ones (`\p{Cf}`), and the two joiners
 * in values (never in names). Refused, in this order when several are there: a direction control, a tag character, any
 * other format character, a joiner in a field name. Nothing is ever stripped: what passes is sent as it is.
 */
export function argsCharProblem(args: unknown): 'direction_chars' | 'tag_chars' | 'format_chars' | 'joiner_in_name' | null {
  let direction = false
  let tag = false
  let format = false
  let joinerName = false
  const text = (s: string, name: boolean) => {
    if (DIRECTION.test(s)) direction = true
    if (TAG.test(s)) tag = true
    if (otherFormat(s)) format = true
    if (name && JOINER.test(s)) joinerName = true
  }
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v === 'string') text(v, false)
    else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        text(k, true)
        stack.push(val)
      }
    }
  }
  if (direction) return 'direction_chars'
  if (tag) return 'tag_chars'
  if (format) return 'format_chars'
  if (joinerName) return 'joiner_in_name'
  return null
}

/** True when the character rule refuses the arguments (`argsCharProblem`). */
export const argsHaveFormatChars = (args: unknown): boolean => argsCharProblem(args) !== null

/** True when any string value (never a name) holds one of the two joiners: the card says so in a note. */
export function argsHaveJoiners(args: unknown): boolean {
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v === 'string') {
      if (JOINER.test(v)) return true
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const val of Object.values(v as Record<string, unknown>)) stack.push(val)
    }
  }
  return false
}

/**
 * Every rule at once: the first reason the arguments are refused, or null when they may go on a card and out exactly as
 * they are. The order: the caps (levels first, so nothing recurses into a deep body), the reserved keys, the characters.
 */
export function mcpArgsRefusal(args: Record<string, unknown>): McpArgsRefusal | null {
  return argsOverCaps(args) ?? (argsHaveReservedKeys(args) ? 'reserved_keys' : null) ?? argsCharProblem(args)
}
