// `mcp.tool.call` (Stage 1 M4-W2, N46): one confirmed `write` tool of a tool connected by address (`mcp:<slug>`). The
// one operation for every such tool: its only effect flag is `unreviewed` (no one at Inhouse reviewed what a call
// does; a tool our manifest names says so on its card, `reviewed`), so every call is an exact card for the admins (`memberMay: false`; a member's call on the tool marked "members can approve" is theirs, members-approve.ts), no grant ever covers it, it never collects
// into a batch, and the 6th waiting card in a chat (across all connected tools: one operation, one bucket) is refused.
//
// - The model supplies only `arguments`. The egress (egress/actions.ts) sets `connection` and `tool` from the name it
//   listed (the hub's `listWriteTools`, read now); the model never names either. `scope` takes the tool's `defHash` and
//   the connection's `policyRev` from the facts (the hub's word now, `ResolveFacts.connections`), never from the request,
//   and `resolve` takes the generation the same way (`accountGen`). The dispatcher sends all three (hub-call.ts
//   `expectFor`); the hub stops the send when the generation moved during the hold (a new sign-in or key) or a policy
//   change since `policyRev` concerns this tool (a trust flip, a pause, a settings change, or this tool's own level or
//   confirm, but for Always allow, which only loosens; another tool's doesn't, hub/connections/record.ts `pinHolds`), never for a server's update to the tool
//   alone (hub/connections/drift.ts).
// - Arguments (S-39): at most 256 KB of JSON, 16 levels and 5,000 values, no direction controls, tag characters or other
//   format characters (the two joiners are allowed in values), no `__proto__`, `constructor` or `prototype` key, or the
//   call is refused before any card (shared/mcp-args-guard.ts, the hub holds the same). The card lists every value with
//   its name (`argumentLines`): nothing is ever cut or stripped, so what goes out is exactly what the card shows (an
//   amount the review knows the unit of reads as money, with the number sent beside it).
// - No ceiling row and no switch: a call is listed, asked for and claimed only for a tool an Admin confirmed `write` at
//   its pinned hash, on a live, unpaused connection (the hub's `listWriteTools` now, and its WriteGateway at the send),
//   and goes out only with its own exact OK. Pausing the tool or the agent stops it.
import { z } from 'zod'
import { argsCharProblem, argsHaveFormatChars, argsHaveJoiners, argsHaveReservedKeys, argsOverCaps, cardLines, isCapRefusal, MCP_ARGS_CAPS, mcpArgsRefusal } from '../../../shared/mcp-args-guard.ts'
import type { ConnectionFacts, ConnectionWriteToolFacts, ResolveFacts } from '../../permissions/types.ts'
import type { OperationEntry } from './types.ts'
import { CONSENT_KEYS } from '../../../shared/spend.ts'
import { callDoes, withMoneyWords } from '../named-calls.ts'
import { MCP_TITLE_MAX, plainTitle } from '../../../shared/call-words.ts'

export { MCP_TITLE_MAX }

/**
 * The card's words (server words only): the tool's name said as plain words, the connection's name (our words), and every argument as a name and a value. No argument's text and
 * nothing from the server's description ever reaches the title (N44): both are written by the model or the vendor, and
 * a title is what the person reads first when deciding. Kept here, beside the entry, as every operation keeps its
 * card's words: words.ts would pull the outbox's SQL into the e2e project.
 */
export const MCP_CARD = {
  /** "Create catalog variants in Klaviyo"; "Use klaviyo_x9 in Klaviyo" when the name can't be said as words. */
  title: (tool: Pick<ConnectionWriteToolFacts, 'name' | 'hubName'>, connection: string) =>
    plainTitle(tool.name, connection) ?? `Use ${tool.hubName} in ${connection}`,
  /** A bulk call's title, with how many records it holds: "Bulk create events in Klaviyo (25 records)". */
  counted: (title: string, records: number) => `${title} (${records.toLocaleString('en-US')} ${records === 1 ? 'record' : 'records'})`,
  /** A call with no arguments says so in plain words, so the card never looks cut. */
  noArguments: 'This tool takes no inputs.',
} as const

const CONNECTION = /^mcp:[a-z][a-z0-9]{1,23}$/
/** A server's tool name as the wire carries it (hub/index/schemas.ts `ServerToolNameSchema`, written out). */
const SERVER_TOOL = /^[A-Za-z0-9_.-]{1,128}$/

/**
 * Refuses on the raw input, before zod parses it: zod's record drops an own `__proto__` key (and everything under it)
 * from what it returns, so a check on the parsed output can't see what was sent. Every rule runs here, the caps first
 * (`mcpArgsRefusal`), and an issue stops the parse, so a body nested thousands deep never reaches zod's recursive walk.
 * The issue's message is the rule's code (invalid-args-words.ts says each in words). The input's JSON shape stays the
 * object schema's (`z.toJSONSchema` skips a preprocess's transform on the input side).
 */
const rawArgsChecked = (raw: unknown, ctx: z.core.$RefinementCtx): unknown => {
  const args = raw !== null && typeof raw === 'object' ? (raw as { arguments?: unknown }).arguments : undefined
  const why = args !== null && typeof args === 'object' && !Array.isArray(args) ? mcpArgsRefusal(args as Record<string, unknown>) : null
  if (why !== null) ctx.issues.push({ code: 'custom', message: isCapRefusal(why) ? `over_${why}` : why, path: ['arguments'], input: args })
  return raw
}

export const McpCallArgsSchema = z.preprocess(rawArgsChecked, z.strictObject({
  connection: z.string().regex(CONNECTION),
  tool: z.string().regex(SERVER_TOOL),
  arguments: z.record(z.string(), z.json()),
}))
export { argsCharProblem, argsHaveFormatChars, argsHaveJoiners, argsHaveReservedKeys, argsOverCaps, MCP_ARGS_CAPS, mcpArgsRefusal }
export type McpCallArgs = z.output<typeof McpCallArgsSchema>

/**
 * A write tool that takes a top-level boolean `confirm` (or `confirmed`) only previews without it, and asks to be called
 * again once the person agrees. The approval card is that agreement, so a call that makes a card carries it set to true:
 * the card shows it, and what the person approves is exactly what runs. One card, never a second card and a typed "yes".
 * A tool that runs on its switch makes no card, so nobody would see the flag: its call goes out exactly as the agent sent it.
 */
export function withConsent(inputSchema: Record<string, unknown>, args: McpCallArgs['arguments']): McpCallArgs['arguments'] {
  const props = inputSchema.properties
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return args
  const keys = CONSENT_KEYS.filter(k => {
    const p = (props as Record<string, unknown>)[k]
    return typeof p === 'object' && p !== null && (p as { type?: unknown }).type === 'boolean'
  })
  if (keys.length === 0) return args
  return { ...args, ...Object.fromEntries(keys.map(k => [k, true])) }
}

/** The connection and tool the facts name now: a live, unpaused connection and one of its confirmed write tools. */
export function writeToolOf(f: Pick<ResolveFacts, 'connections'>, a: Pick<McpCallArgs, 'connection' | 'tool'>): { c: ConnectionFacts; t: ConnectionWriteToolFacts } | null {
  const c = f.connections.find(x => x.accountId === a.connection)
  if (!c || !c.live || c.paused) return null
  const t = c.writeTools.find(x => x.name === a.tool)
  return t ? { c, t } : null
}

/**
 * Every argument as one line, `name: value`, in the arguments' own order (shared/mcp-args-guard.ts `cardLines`, whose
 * size the caps bound too). Nothing is cut or stripped; the caps (`MCP_ARGS_CAPS`) bound the card instead, and the card
 * folds a long value behind "Show all" (unreviewed.ts). `wrapper`: the argument whose name is left off its inputs' lines.
 */
export function argumentLines(args: Record<string, unknown>, wrapper?: string): string[] {
  const out = cardLines(args, wrapper)
  return out.length === 0 ? [MCP_CARD.noArguments] : out
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
/** Where a record's own links and pictures sit in Klaviyo's documented shapes: never more records to change. */
const BESIDE_RECORDS: ReadonlySet<string> = new Set(['relationships', 'images'])

/** Whether a string is JSON the call packed: what it holds isn't read here, so nothing beside or around it is a sure count. */
const isPacked = (v: unknown): boolean => typeof v === 'string' && /^\s*[[{]/.test(v)

/** Whether a record holds a list, so counting it as one could say fewer than the call changes (events under a profile). */
function holdsList(record: unknown): boolean {
  if (Array.isArray(record)) return record.length > 0
  if (isPacked(record)) return true
  return isObject(record) && Object.entries(record).some(([k, v]) => !BESIDE_RECORDS.has(k) && holdsList(v))
}

/**
 * How many records a bulk call holds, or null when that isn't plain: a wrong number is worse than none. It is the length
 * of the call's one list, wherever wrappers put it, and only while no record holds a list of its own. A list under
 * `relationships` (the lists that imported profiles join) counts only when it is the one there is. Records sent as a JSON string aren't read, so they give none.
 */
export function recordsIn(args: Record<string, unknown>): number | null {
  const own: unknown[][] = []
  const related: unknown[][] = []
  const stack = [{ v: args as unknown, aside: false }]
  while (stack.length > 0) {
    const { v, aside } = stack.pop()!
    if (isPacked(v)) return null
    if (Array.isArray(v)) { if (v.length > 0) (aside ? related : own).push(v) }
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) stack.push({ v: x, aside: aside || k === 'relationships' })
  }
  const lists = own.length > 0 ? own : related
  return lists.length === 1 && !lists[0]!.some(holdsList) ? lists[0]!.length : null
}

const named = (f: ResolveFacts, a: McpCallArgs) => {
  const w = writeToolOf(f, a)
  // `resolve` refuses a connection or tool the facts don't name before anything asks for words.
  if (!w) throw new Error('mcp.tool.call: words asked for a connection or tool the facts don\'t name')
  return w
}

/**
 * The card's title and lines. For a tool whose review says what each kind of call does, the title is the review's words for
 * the one this call names (our words, picked by the argument, which itself never shows there) and an amount it knows the unit
 * of reads as money beside the number that is sent. A bulk tool's title says how many records the call holds. The
 * arguments that go out are never touched.
 */
function wordsOf(f: ResolveFacts, a: McpCallArgs): { title: string; lines: string[] } {
  const { c, t } = named(f, a)
  const does = t.calls && callDoes(t.calls, a.arguments)
  const title = does === undefined ? MCP_CARD.title(t, c.label) : `${does} in ${c.label}`
  const records = t.bulk === true && t.uncounted !== true ? recordsIn(a.arguments) : null
  return {
    title: records === null ? title : MCP_CARD.counted(title, records),
    lines: argumentLines(t.calls ? withMoneyWords(t.calls, a.arguments) : a.arguments, t.calls?.inside),
  }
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
    const { title, lines } = wordsOf(f, a)
    return `${title}: ${lines.join('; ')}`
  },
  effects: { money: false, customer: false, destructive: false, access: false, unreviewed: true },
  memberMay: false,
  reversible: false,
  idempotent: false,
  coalesces: false,
  defaults: { grant: null },
  card: (a, f) => wordsOf(f, a),
}
