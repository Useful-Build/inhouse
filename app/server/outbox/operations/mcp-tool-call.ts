// `mcp.tool.call` (Stage 1 M4-W2, N46): one confirmed `write` tool of a tool connected by address (`mcp:<slug>`). The
// one operation for every such tool: its only effect flag is `unreviewed` (no one at Inhouse reviewed what the tool
// does), so every call is an exact card for the admins (`memberMay: false`), no grant ever covers it, it never collects
// into a batch, and the 6th waiting card in a chat (across all connected tools: one operation, one bucket) is refused.
//
// - The model supplies only `arguments`. The egress (egress/actions.ts) sets `connection` and `tool` from the name it
//   listed (the hub's `listWriteTools`, read now); the model never names either. `scope` takes the tool's `defHash` and
//   the connection's `policyRev` from the facts (the hub's word now, `ResolveFacts.connections`), never from the request,
//   and `resolve` takes the generation the same way (`accountGen`). The dispatcher pins all three on the send (hub-call.ts
//   `expectFor`), so a trust flip, a pause, a new confirm or a changed tool during the hold stops it.
// - Arguments: at most 8 KiB of canonical JSON, 6 levels and 60 values, or the call is refused before any card. The card
//   lists every value with its name (`argumentLines`): nothing is ever cut from it.
// - Off in every deployable build (`MCP_WRITES_ON`, api/ceiling-store.ts): refused at the listing, the request, the
//   ceiling's write and list, the claim and the hub's WriteGateway.
import { z } from 'zod'
import { canonicalJson, jsonDepth } from '../../../shared/protocol/index.ts'
import type { ConnectionFacts, ConnectionWriteToolFacts, ResolveFacts } from '../../permissions/types.ts'
import type { OperationEntry } from './types.ts'

/**
 * The card's words (server words only): the tool's name (ours, N45), the connection's name (our words) and every
 * argument as a name and a value. Nothing from the server's description ever reaches a card (N44). Kept here, beside
 * the entry, as every operation keeps its card's words: words.ts would pull the outbox's SQL into the e2e project.
 */
export const MCP_CARD = {
  /** "Use notes_desk_notes_write in Notes desk". */
  title: (tool: string, connection: string) => `Use ${tool} in ${connection}`,
  /** A call with no arguments says so, so the card never looks cut. */
  noArguments: 'No details.',
} as const

/** N46's caps on one call's arguments. */
export const MCP_ARGS_CAPS = { bytes: 8 * 1024, levels: 6, values: 60 } as const

/**
 * Why arguments are over the caps, or null. Levels: each argument's value is level 1 and every nesting adds one, its
 * leaves included (`{ a: { b: 1 } }` is 2 levels); a value is a leaf, or an empty object or list. Never throws: the depth
 * is bounded first, iteratively (`jsonDepth`), before any recursive walk or `canonicalJson`, so a body nested thousands
 * deep is refused `levels`, not a stack overflow. `jsonDepth` counts the arguments object and only containers, so it is
 * at most one more than the levels here: past `levels + 1` it is surely over, and the walk below decides the rest.
 */
export function argsOverCaps(args: Record<string, unknown>): 'bytes' | 'levels' | 'values' | null {
  if (jsonDepth(args, MCP_ARGS_CAPS.levels + 1) > MCP_ARGS_CAPS.levels + 1) return 'levels'
  if (new TextEncoder().encode(canonicalJson(args)).byteLength > MCP_ARGS_CAPS.bytes) return 'bytes'
  let values = 0
  let deepest = 0
  const walk = (v: unknown, level: number) => {
    deepest = Math.max(deepest, level)
    if (v !== null && typeof v === 'object') {
      const kids = Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)
      if (kids.length === 0) values += 1
      for (const k of kids) walk(k, level + 1)
    } else values += 1
  }
  for (const v of Object.values(args)) walk(v, 1)
  if (deepest > MCP_ARGS_CAPS.levels) return 'levels'
  if (values > MCP_ARGS_CAPS.values) return 'values'
  return null
}

const FORMAT_CHAR = /\p{Cf}/u

/**
 * Stage 2 A5 (L3): true when any argument object key or string value at any depth contains a Unicode format character
 * (`\p{Cf}`: bidi controls, zero-width characters, soft hyphens, tag characters and similar). Iterative so a deeply
 * nested object never overflows the call stack.
 */
export function argsHaveFormatChars(args: unknown): boolean {
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v === 'string') {
      if (FORMAT_CHAR.test(v)) return true
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (FORMAT_CHAR.test(k)) return true
        stack.push(val)
      }
    }
  }
  return false
}

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * True when any argument object key at any depth is `__proto__`, `constructor` or `prototype`. A real tool never needs
 * them, and they are the keys a parser may drop or treat specially (zod's record drops an own `__proto__`), so what the
 * schema parses would differ from what was sent. Run on the raw input, before zod parses it. Iterative, like the above.
 */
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

const CONNECTION = /^mcp:[a-z][a-z0-9]{1,23}$/
/** A server's tool name as the wire carries it (hub/index/schemas.ts `ServerToolNameSchema`, written out). */
const SERVER_TOOL = /^[A-Za-z0-9_.-]{1,128}$/

/**
 * Refuses on the raw input, before zod parses it: zod's record drops an own `__proto__` key (and everything under it)
 * from what it returns, so a check on the parsed output can't see what was sent. The input's JSON shape stays the
 * object schema's (`z.toJSONSchema` skips a preprocess's transform on the input side).
 */
const rawArgsChecked = (raw: unknown, ctx: z.core.$RefinementCtx): unknown => {
  const args = raw !== null && typeof raw === 'object' ? (raw as { arguments?: unknown }).arguments : undefined
  if (argsHaveReservedKeys(args)) ctx.issues.push({ code: 'custom', message: 'reserved_keys', path: ['arguments'], input: args })
  else if (argsHaveFormatChars(args)) ctx.issues.push({ code: 'custom', message: 'format_chars', path: ['arguments'], input: args })
  return raw
}

export const McpCallArgsSchema = z.preprocess(rawArgsChecked, z.strictObject({
  connection: z.string().regex(CONNECTION),
  tool: z.string().regex(SERVER_TOOL),
  arguments: z.record(z.string(), z.json()),
})
  .refine(a => argsOverCaps(a.arguments) === null, { message: 'over_caps', path: ['arguments'] }))
export type McpCallArgs = z.output<typeof McpCallArgsSchema>

/** The connection and tool the facts name now: a live, unpaused connection and one of its confirmed write tools. */
export function writeToolOf(f: Pick<ResolveFacts, 'connections'>, a: Pick<McpCallArgs, 'connection' | 'tool'>): { c: ConnectionFacts; t: ConnectionWriteToolFacts } | null {
  const c = f.connections.find(x => x.accountId === a.connection)
  if (!c || !c.live || c.paused) return null
  const t = c.writeTools.find(x => x.name === a.tool)
  return t ? { c, t } : null
}

/** A key as a path step: plain names as `.name`, anything else quoted (`["a b"]`), so no key can look like another line. */
const step = (k: string, first: boolean) => (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(k) ? `${first ? '' : '.'}${k}` : `[${JSON.stringify(k)}]`)

/**
 * Every argument as one line, `name: value`, in the arguments' own order: strings, numbers, true, false and null as JSON
 * (so a string with a line break stays one line), an empty object or list as `{}` or `[]`. Nothing is cut; the caps
 * (at most 60 values, 8 KiB) bound the card instead.
 */
export function argumentLines(args: Record<string, unknown>): string[] {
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
  for (const [k, v] of Object.entries(args)) walk(v, step(k, true))
  return out.length === 0 ? [MCP_CARD.noArguments] : out
}

const named = (f: ResolveFacts, a: McpCallArgs) => {
  const w = writeToolOf(f, a)
  // `resolve` refuses a connection or tool the facts don't name before anything asks for words.
  if (!w) throw new Error('mcp.tool.call: words asked for a connection or tool the facts don\'t name')
  return w
}

export const mcpToolCall: OperationEntry<McpCallArgs> & { key: 'mcp.tool.call' } = {
  key: 'mcp.tool.call',
  // Never a name the agent calls: each connected write tool is listed under its own name (egress/actions.ts), and
  // `operationForTool` never answers this operation (index.ts), so no call can name a connection or tool itself.
  tool: 'mcp.tool.call',
  description: 'A write on a tool connected by address. Listed per tool, never under this name.',
  // Never named by its own tool (the `actions` server lists each connected write tool under its own name); the acting
  // line names it with the connections whose write tools are listed (prompt/actions.ts `connectedChange`).
  promptWords: 'make a change through a write tool of a tool connected by address',
  pageLine: "Runs a write tool of a tool connected by address, one the Inhouse team confirmed. Inhouse hasn't reviewed what it does, so only an admin approves each call.",
  args: McpCallArgsSchema,
  connector: 'mcp',
  scope(a, f): Record<string, string> | { refuse: 'account_unavailable' } {
    const w = writeToolOf(f, a)
    if (!w) return { refuse: 'account_unavailable' }
    return { connection: w.c.accountId, tool: w.t.name, defHash: w.t.defHash, policyRev: String(w.c.policyRev) }
  },
  records: () => 1,
  units: () => 1,
  unitsLabel: 'calls',
  itemLine(a, f) {
    const { c, t } = named(f, a)
    return `${MCP_CARD.title(t.hubName, c.label)}: ${argumentLines(a.arguments).join('; ')}`
  },
  effects: { money: false, customer: false, destructive: false, access: false, unreviewed: true },
  memberMay: false,
  reversible: false,
  idempotent: false,
  coalesces: false,
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
  card(a, f) {
    const { c, t } = named(f, a)
    return { title: MCP_CARD.title(t.hubName, c.label), lines: argumentLines(a.arguments) }
  },
}
