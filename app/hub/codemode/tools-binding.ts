// A script's `tools`: what `tools.<server>.<tool>(args)` reaches from inside code_run's
// sandbox, and what code_describe lists. Plain logic over the ready gateway's deps, so the Node project tests it.
//
// What is in `tools`, and nothing else:
// - `tools.shopify.<tool>`: the brand's own compiled read tools (Shopify's), by our name less its `<connector>_` prefix
//   (`orders_search`). Code mode's own tools never (no script runs a script). Each call goes through `callReadyTool`, so
//   readiness, pause and the tool's own input check hold as on a direct call. Slack's reads are its connection's
//   (`tools.<slug>.<tool>`, below) since open-tools T3b.
// - `tools.<slug>.<tool>`: a tool connected by address, by our name `<slug>_<tool>`, only while the connection is
//   trusted (an untrusted one isn't in `tools`, so no transformation inside a script carries data to it). Each call
//   runs inside the connection's own object through connectionCall (read.ts `readCallOp`), so the confirm, the hash
//   check, pause, freshness and the destination rule hold unchanged, and trust is checked there at the start and again
//   at every last check before a request leaves (drift.ts): a flip during a script refuses its next call.
//   A connection's tool whose name a compiled tool holds isn't listed anywhere (registry.ts), so it isn't here either.
// - A name that is none of these answers `unknown_tool`, before anything is asked.
//
// Bytes, charged before any shaping: a connection's read reports what it read off the wire, retries included, and
// is held to what the script has left (sdk.ts `McpToolCall.budget`); a compiled tool is charged each answer its upstream
// client returned (each Shopify GraphQL answer's data), before the tool shapes them, and its client refuses any request
// once the script's total is spent.
//
// Writes from a script. Only on a code_run call BrandAgent admitted (`propose`, so a `ProposalList`
// is passed), a script call that names a write doesn't run: it records a proposal (the write tool's name as the `actions`
// server lists it, and the arguments, unchecked) and answers `{ proposed: true }`. Nothing goes upstream and it isn't one
// of the script's MAX_CALLS calls. The writes a script can name:
// - `tools.shopify.<tool>` and `tools.slack.<tool>` that are a compiled write operation's tool (`shopify_order_tag_add`,
//   `slack_channel_post`: WRITE_OPERATIONS with `.` as `_`), never `mcp.tool.call`;
// - `tools.<slug>.<tool>` that its connection's object lists, now, as a confirmed write of a live, unpaused, trusted
//   connection (an untrusted connection isn't in `tools`, for writes as for reads: it answers `unknown_tool`).
// At most SCRIPT_PROPOSALS_MAX.proposals a script and MAX_PROPOSAL_BYTES of arguments in all; past either the call
// throws. Without a list (a helper, a run with no `actions`, a call BrandAgent didn't admit) the binding is the read-only one: a write
// names no read tool and throws. The product resolves each proposal as it would the same call from the model (records,
// leak and trust included); nothing here is trusted there.
import type { CallerScope, HubResult, ScriptProposal } from '../index/contract'
import { SCRIPT_PROPOSALS_MAX, WRITE_OPERATIONS } from '../index/contract'
import { err, hubError } from '../index/errors'
import { CONNECTION_SLUG, HUB_TOOL_NAME, RESERVED_CONNECTION_SLUGS } from '../index/schemas'
import { callReadyTool, listReadyTools, type ReadyGatewayDeps, type ShopifyReadClient } from '../registry/registry'
import { jsonBytes } from './api'
import type { ScriptBudget, ScriptToolAnswer, ScriptTools } from './types'

/** Code mode's own tools: never in a script's `tools`. */
export const CODE_TOOL_NAMES: ReadonlySet<string> = new Set(['code_run', 'code_describe'])

/**
 * The brand's own servers in a script's `tools`, by connector id: Shopify's compiled reads and writes, and `slack` for
 * the built-in post (`slack_channel_post`, a proposal only; no compiled Slack read exists since open-tools T3b).
 */
export const OWN_SERVERS: readonly string[] = ['shopify', 'slack']

/** One tool a script may reach, as code_describe lists it. */
export type ScriptToolEntry = {
  /** `tools.<server>.<tool>`. */
  server: string
  tool: string
  /** Our name for it (what the model sees in its tool list). */
  name: string
  /** `own`: Shopify's; `connection`: a trusted tool connected by address. */
  kind: 'own' | 'connection'
  /** The stored, confirmed text (a connection's description is the server's, escaped where it's shown). */
  description: string
  inputSchema: Record<string, unknown>
}

/** A compiled tool's key under its server: our name less `<server>_` when it carries that prefix. */
export const ownKey = (name: string, server: string): string => (name.startsWith(`${server}_`) ? name.slice(server.length + 1) : name)

/** Every tool a script may reach now (code_describe's list). The listing is the ready gateway's, read now. */
export async function listScriptTools(deps: ReadyGatewayDeps): Promise<ScriptToolEntry[]> {
  const out: ScriptToolEntry[] = []
  // As a script's calls: without the call's word on customer details, so no tool that answers them is described.
  for (const t of await listReadyTools({ ...deps, customerDetails: false })) {
    if (CODE_TOOL_NAMES.has(t.name)) continue
    if (t.trust === 'own') {
      if (!OWN_SERVERS.includes(t.connector)) continue
      out.push({ server: t.connector, tool: ownKey(t.name, t.connector), name: t.name, kind: 'own', description: t.description, inputSchema: t.inputSchema })
      continue
    }
    if (t.trust !== 'trusted' || t.source === undefined) continue
    const slug = t.source.slice('mcp:'.length)
    if (`mcp:${slug}` !== t.source || !t.name.startsWith(`${slug}_`)) continue
    out.push({ server: slug, tool: t.name.slice(slug.length + 1), name: t.name, kind: 'connection', description: t.description, inputSchema: t.inputSchema })
  }
  return out
}

/** The most bytes of arguments, all of a script's proposals together (JSON). */
export const MAX_PROPOSAL_BYTES = 128 * 1024

export const PROPOSALS_FULL_MESSAGE = `at most ${SCRIPT_PROPOSALS_MAX.proposals} proposed writes per script`
export const PROPOSALS_ENDED_MESSAGE = 'the script has finished: a write proposed after it returned was not recorded'
export const PROPOSALS_BYTES_MESSAGE = `at most ${MAX_PROPOSAL_BYTES / 1024} KB of proposed writes' details per script; propose fewer or smaller writes`

/** The compiled write tools a script may propose, by our name: each operation key with `.` as `_`. */
export const COMPILED_WRITE_TOOLS: ReadonlySet<string> = new Set(
  WRITE_OPERATIONS.filter(k => k !== 'mcp.tool.call').map(k => k.replaceAll('.', '_')),
)

/**
 * One script's proposals, in order. Filled only through `scriptTools`' `propose`; read once the script has finished
 * (route.ts hands them over only when it finished cleanly).
 */
export class ProposalList {
  readonly #list: ScriptProposal[] = []
  #bytes = 0
  #frozen = false
  get proposals(): ScriptProposal[] {
    return this.#list.map(p => ({ ...p }))
  }
  /** At the cap: nothing more is taken (a connection's write isn't even looked up). */
  get full(): boolean {
    return this.#list.length >= SCRIPT_PROPOSALS_MAX.proposals
  }
  /** The script has ended (route.ts, right after the run): a write it never awaited can't land after. */
  freeze(): void {
    this.#frozen = true
  }
  /** The refusal of a proposal past the cap. */
  static fullAnswer(): ScriptToolAnswer {
    return { ok: false, error: hubError('rate_limited'), bytes: 0, fixed: PROPOSALS_FULL_MESSAGE }
  }
  add(tool: string, args: Record<string, unknown>): ScriptToolAnswer {
    if (this.#frozen) return { ok: false, error: hubError('internal'), bytes: 0, fixed: PROPOSALS_ENDED_MESSAGE }
    if (this.full) return ProposalList.fullAnswer()
    const bytes = jsonBytes({ tool, args })
    if (this.#bytes + bytes > MAX_PROPOSAL_BYTES) return { ok: false, error: hubError('result_too_large'), bytes: 0, fixed: PROPOSALS_BYTES_MESSAGE }
    this.#bytes += bytes
    // A copy: the script's own object never changes what was recorded.
    this.#list.push({ tool, args: JSON.parse(JSON.stringify(args)) as Record<string, unknown> })
    return { ok: true, value: { proposed: true }, bytes: 0, proposed: true }
  }
}

/** What a compiled tool's upstream clients have read for one script call, against what the script had left. */
type Meter = { left: number; spent: number; over: boolean }

const overBudget = <T>(meter: Meter): HubResult<T> => {
  meter.over = true
  return err('result_too_large')
}

/** The Shopify client a compiled tool gets inside a script: each answer charged as it arrives, nothing sent once spent. */
export function meteredShopify(inner: ShopifyReadClient, meter: Meter): ShopifyReadClient {
  return {
    async graphql(document, variables, apiVersion) {
      if (meter.over || meter.spent >= meter.left) return overBudget(meter)
      const r = await inner.graphql(document, variables, apiVersion)
      if (!r.ok) return r
      meter.spent += jsonBytes(r.value.data)
      return meter.spent > meter.left ? overBudget(meter) : r
    },
    // A compiled tool's fixed read (analytics, disputes), charged the same way.
    ...(inner.protectedRead ? {
      async protectedRead(name: string, args: unknown) {
        if (meter.over || meter.spent >= meter.left) return overBudget(meter)
        const r = await inner.protectedRead!(name, args)
        if (!r.ok) return r
        meter.spent += jsonBytes(r.value.data)
        return meter.spent > meter.left ? overBudget(meter) : r
      },
    } : {}),
  }
}


/** The compiled tool `tools.<server>.<tool>` names, or null. Code mode's own tools, writes and server-audience tools never. */
function ownTool(deps: ReadyGatewayDeps, server: string, tool: string): string | null {
  if (!OWN_SERVERS.includes(server)) return null
  for (const t of deps.registry.tools.values()) {
    // A server-audience tool (figures reads) is never a script's, whoever runs it; nor is one that answers customer details.
    if (t.connector.id !== server || t.mode !== 'read' || t.audience === 'server' || t.customerDetails === true || CODE_TOOL_NAMES.has(t.name)) continue
    if (ownKey(t.name, server) === tool) return t.name
  }
  return null
}

/** Our name for `tools.<slug>.<tool>` on a connection, or null when it can't be one a listing would show. */
function connectionTool(deps: ReadyGatewayDeps, server: string, tool: string): string | null {
  if (!CONNECTION_SLUG.test(server) || (RESERVED_CONNECTION_SLUGS as readonly string[]).includes(server)) return null
  const name = `${server}_${tool}`
  if (!HUB_TOOL_NAME.test(name)) return null
  // As the listing: a name a compiled tool holds is the compiled tool's, never a connection's.
  if (deps.registry.tools.has(name)) return null
  return name
}

/**
 * The backend of one script's `tools`, over the ready gateway's deps and the caller's scope. The deps a compiled tool
 * runs with are the gateway's own, its upstream clients metered, with no code mode and no connections (so no script
 * reaches code mode, and a compiled name never falls through to a connection).
 */
export function scriptTools(deps: ReadyGatewayDeps, scope: CallerScope, proposals?: ProposalList): ScriptTools {
  // The connection writes this script has already proposed. Only such a name is refused unlooked-up once
  // the list is full; any other name may be a read, so it is looked up (the dispatch cap and refusals counted as calls
  // bound those lookups, api.ts).
  const seenWrites = new Set<string>()
  return {
    // Only with a list. Null for anything that isn't a write a script may propose (the call then runs
    // as a read, counted). A connection's name asks its one object (its stored snapshot, never upstream).
    ...(proposals ? {
      async propose(server: string, tool: string, args: Record<string, unknown>): Promise<ScriptToolAnswer | null> {
        if (OWN_SERVERS.includes(server)) {
          // A built-in tool switched off for the turn takes no proposal: the call runs as a read, which it isn't.
          if (deps.registry.modules.some(m => m.id === server && deps.off?.has(m.accountId))) return null
          const name = `${server}_${tool}`
          return COMPILED_WRITE_TOOLS.has(name) ? proposals.add(name, args) : null
        }
        const name = connectionTool(deps, server, tool)
        if (name === null || !deps.connections?.writeTool) return null
        // Past the cap a write already seen isn't looked up again (a name not seen may be a read: looked up).
        if (proposals.full && seenWrites.has(name)) return ProposalList.fullAnswer()
        const w = await deps.connections.writeTool(name)
        if (w === null) return null
        // An untrusted connection isn't in `tools`, for a write as for a read.
        if (!w.trusted) return { ok: false, error: hubError('unknown_tool'), bytes: 0 }
        seenWrites.add(name)
        return proposals.add(w.hubName, args)
      },
    } : {}),
    name: (server, tool) => ownTool(deps, server, tool) ?? connectionTool(deps, server, tool),
    async call(server: string, tool: string, args: Record<string, unknown>, budget: ScriptBudget): Promise<ScriptToolAnswer> {
      const own = ownTool(deps, server, tool)
      if (own !== null) {
        const meter: Meter = { left: budget.bytes, spent: 0, over: false }
        const { codemode: _codemode, connections: _connections, ...rest } = deps
        const metered: ReadyGatewayDeps = {
          ...rest,
          // A script's read never carries the call's word on customer details, whatever the deps it was handed say.
          customerDetails: false,
          shopifyFor: c => meteredShopify(deps.shopifyFor(c), meter),
        }
        const r = await callReadyTool(metered, scope, own, args)
        if (meter.over) return { ok: false, error: hubError('result_too_large', own), bytes: meter.spent, overBudget: true }
        return r.ok ? { ok: true, value: r.value.data, bytes: meter.spent } : { ok: false, error: r.error, bytes: meter.spent }
      }
      const name = connectionTool(deps, server, tool)
      if (name === null || !deps.connections) return { ok: false, error: hubError('unknown_tool'), bytes: 0 }
      const r = await deps.connections.call(name, args, { trustedOnly: true, budget })
      if (!r.ok) {
        const bytes = r.bytes ?? 0
        // A read held to the bytes left that came back too large ran past them (its cap was what was left).
        // A paused or signed-out connection answers `unknown_tool` too; the hub's reason tells it from a made-up name.
        const why = r.error.code === 'unknown_tool' ? (await deps.connections.whyNotListed?.(name))?.why : undefined
        const unread = why !== undefined && why !== 'write_now'
        return { ok: false, error: r.error, bytes, ...(r.error.code === 'result_too_large' ? { overBudget: true as const } : {}), ...(unread ? { unread: true as const } : {}) }
      }
      const { bytes, ...answer } = r.value
      // A script's read always reports what it read (read.ts); an answer without it is refused, never charged a guess.
      if (typeof bytes !== 'number') return { ok: false, error: hubError('internal', name), bytes: 0 }
      return { ok: true, value: answer, bytes, source: `mcp:${server}` }
    },
  }
}
