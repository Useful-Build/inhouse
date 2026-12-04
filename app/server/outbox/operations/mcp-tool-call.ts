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
// - Arguments (S-39): at most 32 KB of JSON, 8 levels and 200 values, no direction controls, tag characters or other
//   format characters (the two joiners are allowed in values), no `__proto__`, `constructor` or `prototype` key, or the
//   call is refused before any card (shared/mcp-args-guard.ts, the hub holds the same). The card lists every value with
//   its name (`argumentLines`): nothing is ever cut or stripped, so what goes out is exactly what the card shows.
// - Behind the two-half master switch (Stage 2 A6): the product's `t:mcp_writes` (permissions/mcp-writes.ts) refuses it
//   at the listing, the prompt, the request and inside the claim; the hub's `MCP_WRITES` variable at the hub's
//   `listWriteTools` and WriteGateway. It goes out only while both are on.
import { z } from 'zod'
import { argsCharProblem, argsHaveFormatChars, argsHaveJoiners, argsHaveReservedKeys, argsOverCaps, MCP_ARGS_CAPS, mcpArgsRefusal } from '../../../shared/mcp-args-guard.ts'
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
  if (why !== null) ctx.issues.push({ code: 'custom', message: why === 'levels' || why === 'bytes' || why === 'values' ? `over_${why}` : why, path: ['arguments'], input: args })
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

/** A key as a path step: plain names as `.name`, anything else quoted (`["a b"]`), so no key can look like another line. */
const step = (k: string, first: boolean) => (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(k) ? `${first ? '' : '.'}${k}` : `[${JSON.stringify(k)}]`)

/**
 * Every argument as one line, `name: value`, in the arguments' own order: strings, numbers, true, false and null as JSON
 * (so a string with a line break stays one line), an empty object or list as `{}` or `[]`. Nothing is cut or stripped;
 * the caps (`MCP_ARGS_CAPS`) bound the card instead, and the card folds a long value behind "Show all" (unreviewed.ts).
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
