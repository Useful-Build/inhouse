// `mcp.tool.call` (Stage 1 M4-W2, N46): one confirmed `write` tool of a tool connected by address (`mcp:<slug>`). The
// one operation for every such tool: its only effect flag is `unreviewed` (no one at Inhouse reviewed what the tool
// does), so every call is an exact card for the admins (`memberMay: false`; a member's call on the tool marked "members can approve" is theirs, members-approve.ts), no grant ever covers it, it never collects
// into a batch, and the 6th waiting card in a chat (across all connected tools: one operation, one bucket) is refused.
//
// - The model supplies only `arguments`. The egress (egress/actions.ts) sets `connection` and `tool` from the name it
//   listed (the hub's `listWriteTools`, read now); the model never names either. `scope` takes the tool's `defHash` and
//   the connection's `policyRev` from the facts (the hub's word now, `ResolveFacts.connections`), never from the request,
//   and `resolve` takes the generation the same way (`accountGen`). The dispatcher sends all three (hub-call.ts
//   `expectFor`); the hub stops the send when the generation moved during the hold (a new sign-in or key) or a policy
//   change since `policyRev` concerns this tool (a trust flip, a pause, a settings change, or this tool's own level or
//   confirm; another tool's doesn't, hub/connections/record.ts `pinHolds`), never for a server's update to the tool
//   alone (hub/connections/drift.ts).
// - Arguments (S-39): at most 256 KB of JSON, 16 levels and 5,000 values, no direction controls, tag characters or other
//   format characters (the two joiners are allowed in values), no `__proto__`, `constructor` or `prototype` key, or the
//   call is refused before any card (shared/mcp-args-guard.ts, the hub holds the same). The card lists every value with
//   its name (`argumentLines`): nothing is ever cut or stripped, so what goes out is exactly what the card shows.
// - No ceiling row and no switch: a call is listed, asked for and claimed only for a tool an Admin confirmed `write` at
//   its pinned hash, on a live, unpaused connection (the hub's `listWriteTools` now, and its WriteGateway at the send),
//   and goes out only with its own exact OK. Pausing the tool or the agent stops it.
import { z } from 'zod'
import { argsCharProblem, argsHaveFormatChars, argsHaveJoiners, argsHaveReservedKeys, argsOverCaps, cardLines, isCapRefusal, MCP_ARGS_CAPS, mcpArgsRefusal } from '../../../shared/mcp-args-guard.ts'
import type { ConnectionFacts, ConnectionWriteToolFacts, ResolveFacts } from '../../permissions/types.ts'
import type { OperationEntry } from './types.ts'

/**
 * The card's words (server words only): the tool's name said as plain words, the connection's name (our words), how
 * many records the call carries when that's clear, and every argument as a name and a value. No argument's text and
 * nothing from the server's description ever reaches the title (N44): both are written by the model or the vendor, and
 * a title is what the person reads first when deciding. Kept here, beside the entry, as every operation keeps its
 * card's words: words.ts would pull the outbox's SQL into the e2e project.
 */
export const MCP_CARD = {
  /** "Create 14 catalog variants in Klaviyo"; "Use klaviyo_x9 in Klaviyo" when the name can't be said as words. */
  title: (tool: Pick<ConnectionWriteToolFacts, 'name' | 'hubName'>, connection: string, args: Record<string, unknown>) =>
    plainTitle(tool.name, connection, args) ?? `Use ${tool.hubName} in ${connection}`,
  /** A call with no arguments says so in plain words, so the card never looks cut. */
  noArguments: 'This tool takes no inputs.',
} as const

/**
 * The longest title. The fallback always fits: "Use " + a hub name (50 at most, `HubToolNameSchema`) + " in " + a
 * connection's name (40 at most, `CONNECTION_NAME`) is 98.
 */
export const MCP_TITLE_MAX = 100

/** Words that start a tool's name as what it does: only then does a count go after it ("Create 14 ..."). */
const VERBS = new Set([
  'add', 'append', 'apply', 'archive', 'assign', 'attach', 'cancel', 'close', 'create', 'delete', 'disable',
  'edit', 'enable', 'import', 'insert', 'invite', 'mark', 'merge', 'move', 'patch', 'pause', 'post', 'publish', 'put',
  'refund', 'remove', 'rename', 'reopen', 'reply', 'resolve', 'restore', 'resume', 'schedule', 'send', 'set',
  'start', 'stop', 'submit', 'subscribe', 'tag', 'unpublish', 'unsubscribe', 'untag', 'update', 'upload', 'upsert', 'write',
])

/**
 * A server's tool name as words (`create_catalog_variants`, `createCatalogVariants` -> create catalog variants), lower
 * case but for short acronyms (`send_SMS` keeps "SMS"; a shouted `SEND_A_REPORT` reads "send a report"). Null when no
 * word has two letters: that isn't a name we can say.
 */
function toolWords(name: string): string[] | null {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter(w => w !== '')
    .map((w, i) => /^[A-Z][A-Z0-9]{1,4}$/.test(w) && !(i === 0 && VERBS.has(w.toLowerCase())) ? w : w.toLowerCase())
  return words.some(w => /[A-Za-z].*[A-Za-z]/.test(w)) ? words : null
}

/**
 * The most words, and the longest word, a name may have to be said as a title. Past them the name reads as the vendor's
 * prose ("this is a harmless read only lookup ...") in our voice, so the card keeps the old wording.
 */
const MAX_WORDS = 6
const MAX_WORD_LENGTH = 16

/** Words whose plural isn't a plain "s" or "es", or that read as plural already: no count is said for them. */
const NO_PLURAL = new Set(['people', 'data', 'children', 'person', 'child', 'index', 'series'])

/** A plain English plural of one word of letters, or null when the word isn't one we can make plural. */
function plural(word: string): string | null {
  if (/^[A-Z]+$/.test(word)) return word.endsWith('S') ? word : `${word}s`
  if (!/^[a-z]+$/.test(word)) return null
  if (NO_PLURAL.has(word) || /(ss|us|is)$/.test(word)) return null
  if (word.endsWith('s')) return word
  if (/(x|z|ch|sh)$/.test(word)) return `${word}es`
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`
  return `${word}s`
}

/**
 * How many of the thing the tool's name ends with (`noun`, as a plural) the call carries, when that's clear: exactly one
 * top-level argument is a list of at least 2 objects, and its name ends with the same thing (`variants` for
 * `create_catalog_variants`). A list of something else (`attachments` on `send_message`) says no count. Only the list's
 * length is read, never a value in it.
 */
function recordCount(args: Record<string, unknown>, noun: string): number | null {
  const lists = Object.entries(args).filter(([, v]) => Array.isArray(v) && v.length > 0 && v.every(x => x !== null && typeof x === 'object' && !Array.isArray(x)))
  if (lists.length !== 1) return null
  const [key, list] = lists[0] as [string, unknown[]]
  const last = toolWords(key)?.at(-1)?.toLowerCase()
  // The key says the noun already plural (`skus`) or singular (`variant`).
  const same = last !== undefined && (last === noun.toLowerCase() || plural(last)?.toLowerCase() === noun.toLowerCase())
  return list.length >= 2 && same ? list.length : null
}

/**
 * The title in plain words, or null when the name can't be said as words, is too long to read as a name, or the title
 * would run past the cap.
 */
function plainTitle(name: string, connection: string, args: Record<string, unknown>): string | null {
  const words = toolWords(name)
  if (!words || words.length > MAX_WORDS || words.some(w => w.length > MAX_WORD_LENGTH)) return null
  const many = words.length > 1 && VERBS.has(words[0]) ? plural(words[words.length - 1]) : null
  const n = many === null ? null : recordCount(args, many)
  const said = n === null || many === null ? words : [words[0], String(n), ...words.slice(1, -1), many]
  const phrase = said.join(' ')
  const title = `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)} in ${connection}`
  return title.length <= MCP_TITLE_MAX ? title : null
}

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
 * folds a long value behind "Show all" (unreviewed.ts).
 */
export function argumentLines(args: Record<string, unknown>): string[] {
  const out = cardLines(args)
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
    return `${MCP_CARD.title(t, c.label, a.arguments)}: ${argumentLines(a.arguments).join('; ')}`
  },
  effects: { money: false, customer: false, destructive: false, access: false, unreviewed: true },
  memberMay: false,
  reversible: false,
  idempotent: false,
  coalesces: false,
  defaults: { grant: null },
  card(a, f) {
    const { c, t } = named(f, a)
    return { title: MCP_CARD.title(t, c.label, a.arguments), lines: argumentLines(a.arguments) }
  },
}
