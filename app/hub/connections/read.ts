// Reads from a connection, live. What the ReadGateway lists and runs for a tool connected
// by address, alongside the compiled connectors (registry.ts `listReadyTools`, `callReadyTool`).
//
// - Listed: only a `read` tool an Admin confirmed for its hash under this binding, not hidden, of a connection
//   that is listed in the index, not paused, on an address or a built connector, and `live` or `unavailable` (see "Decided" below). A `new`,
//   `write`, `off`, changed, gone or rejected tool is never listed. The text listed is the stored, confirmed text (the
//   snapshot), never a live answer's; listing never calls the server. Every connection's tools share one answer's room
//   (list-budget.ts): a connection past it is listed cut (each tool by name, with our words and an open schema), never left out.
// - With a name (the egress's per-call "listed now" check, contract.ts `M4CallOptions.name`), the one connection is read
//   from the name's slug and only that object is asked: a slug has no `_`, so `<slug>_<tool>` names exactly one. The
//   object is told the name, so it answers that one tool or none, never the connection's whole list.
// - A call resolves our name to the server's inside the connection's own object, checks it is a confirmed read now, and
//   goes through snapshot.ts `callFresh` (a stale list is refreshed first) and so through connectionCall: the fence, pause,
//   the destination rule and drift.ts's last check on every hop. Its answer is the text parts, `structuredContent` as JSON
//   and the count of dropped parts; the egress frames it as outside data (egress/hub.ts). A tool that ran and
//   answered with an error of its own (`isError`) is an answer too, marked, under the same cut and framing, so the model
//   can read what went wrong; a script's read gets it as the bare refusal it always was. Nothing from a protocol
//   error's text is kept: a refusal is our code and our tool name (and an argument's name, `refusedArgOf`).
// - The connection's trust (the leak rule's word) is the hub's record, listed with each tool; the egress's
//   `argGuard` reads it from this list, never from D1.
//
// Decided here (the first production caller of `callFresh`):
// - An `unavailable` connection (a stale list a refresh couldn't replace) stays listed: its calls are still refused
//   (`upstream_unavailable`) until a list recovers, but a call is what refreshes it (`callFresh`, after the 30 s back-off).
//   Leaving it out of the list would leave nothing to recover it but the Tools page's route 168.
// - No floor on `ttlMs`, so on a server whose lists carry a `ttlMs` of 0 every call lists first,
//   and one failed list makes the connection `unavailable` and blocks calls for the 30 s back-off (fail closed, as v1
//   chose). Since it stays listed, the next call after the back-off refreshes it and recovers it.
// - A failure since a call's list was stored still drops that call's answer (fail closed): a read just fails, and the
//   model may ask again. (A write's answer dropped this way is `sent: 'unknown'`: the write path weighs that.)
// - A late list failure never lands on a newer list (drift.ts, snapshot.ts `refreshNow`), and a call's grace deadline
//   is fixed from the list it started on (`Refreshed.untilMs`), never a newer list's `ttlMs`.
import { z } from 'zod'
import type { HubErrorCode, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { CONNECTION_SLUG, HUB_TOOL_NAME, RequestIdSchema, RESERVED_CONNECTION_SLUGS } from '../index/schemas'
import { log } from '../index/log'
import { settledAnswer } from '../../shared/rpc-answer'
import { TOOL_LINK_MAX_CHARS, TOOL_LINKS_MAX } from '../../shared/protocol/tool-links.ts'
import { CONNECTION_TOO_LARGE, MAX_RESULT_BYTES, REFUSED_ARG, type ConnectionReadAnswer, type ConnectionReadResult, type ConnectionReads, type ConnectionReadTool } from '../registry/registry'
import type { ConnectionGatewayDeps } from './gateway'
import type { ObjectOpContext } from './hooks'
import { callable, callFresh, refreshIfStale, shouldRefreshForRead } from './snapshot'
import { shownNow } from './defaults'
import { cutConnectionAnswer } from '../registry/cut'
import { MEDIA_MAX_URL_CHARS, MEDIA_MAX_URLS } from './media'
import { DEADLINE_MS, MAX_READ_BYTES } from '../codemode/caps'
import { WriteToolInfoSchema } from '../index/schemas'
import { OneToolSchema, WRITE_TOOLS, writeToolsOf } from './write'
import { beforeListDeadline, LIST_TIMED_OUT, withinListRoom } from './list-budget'
import type { ConnectionRecord } from './record'
import { carriesQuote } from '../../shared/spend.ts'
import type { ConnectionState, ToolNotListedWhy } from '../index/contract'

/** The two operations inside a connection's object (hooks.ts `objectOps`). */
export const READ_TOOLS = 'readTools'
export const READ_CALL = 'readCall'
export const WHY_NOT_LISTED = 'whyNotListed'

/** The states whose confirmed read tools are listed (see the module header). */
const LISTED_STATES: ReadonlySet<ConnectionState> = new Set(['live', 'unavailable'])

/** What a connection's object answers for its list: its id, the hub's trust and each listable read tool. */
export type ReadSet = { accountId: string; trusted: boolean; tools: { hubName: string; description: string; inputSchema: Record<string, unknown> }[] }

/** The record's tools listed as reads now, as stored. Pure: the rule in the module header. */
function listedReads(r: ConnectionRecord): ConnectionRecord['tools'] {
  // An address, or a built connector (its code is the transport, so there are no destinations and its id is the target).
  const b = r.binding
  const reachable = (b.transport === 'https' && b.destinations !== null) || (b.transport === 'connector' && b.connector !== null)
  const listable = !r.paused && r.listed && reachable && LISTED_STATES.has(r.state)
  return listable ? r.tools.filter(t => callable(t, 'read')) : []
}

/** Whether the record lists a read tool by this name of ours now. */
const listsRead = (r: ConnectionRecord, hubName: string): boolean => listedReads(r).some(t => t.hubName === hubName)

/** The read tools a record lists now; with `hubName`, that one alone (none when it isn't listed). */
export function readToolsOf(r: ConnectionRecord, hubName?: string): ReadSet {
  const tools = listedReads(r)
    .filter(t => hubName === undefined || t.hubName === hubName)
    .map(t => ({ hubName: t.hubName, description: t.description, inputSchema: structuredClone(t.inputSchema) }))
  return { accountId: r.accountId, trusted: r.trusted, tools }
}

/**
 * Why a tool the record holds by this name isn't listed as a read now, or null: listed, or blocked, or one the record
 * doesn't hold (a made-up name gets no reason). A tool that runs as a write now (its permission changed after the agent
 * read its list) is said as such. For a read, the connection's own state comes first, since nothing of it runs until that
 * is fixed; then a tool the server no longer lists, on a connection that lists the rest.
 */
export function whyNotListedOf(r: ConnectionRecord, hubName: string): ToolNotListedWhy | null {
  if (writeToolsOf(r, null, hubName).length > 0) return 'write_now'
  const tool = r.tools.find(t => t.hubName === hubName)
  if (!tool || tool.mode !== 'read' || listsRead(r, hubName)) return null
  if (r.paused) return 'paused'
  if (r.state === 'sign_in_again' || r.state === 'needs_key') return r.state
  return tool.hidden === 'gone' && LISTED_STATES.has(r.state) ? 'tool_gone' : null
}

const WhyNotListedSchema = z.strictObject({ hubName: z.string().regex(HUB_TOOL_NAME) })

/** Inside the object (past its owner check, so someone else's personal connection never gets here): `whyNotListedOf`. */
export async function whyNotListedOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<ToolNotListedWhy | null>> {
  const parsed = WhyNotListedSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const r = await shownNow(ctx)
  return ok(r ? whyNotListedOf(r, parsed.data.hubName) : null)
}

/** The slug a name of ours starts with, or null when the name can't be one of a connection's tools. */
export function slugOfName(name: string): string | null {
  if (!HUB_TOOL_NAME.test(name)) return null
  const at = name.indexOf('_')
  if (at < 0) return null
  const slug = name.slice(0, at)
  if (!CONNECTION_SLUG.test(slug) || (RESERVED_CONNECTION_SLUGS as readonly string[]).includes(slug)) return null
  return slug
}

/**
 * A stored list old enough to be read again is refreshed in the background: the same refresh a call makes first
 * (snapshot.ts `refreshIfStale`, through connectionCall, so pause, the fence and the destination rule hold), started
 * when a run's tools are listed rather than in front of its first call. Not waited on: the listing answers the stored
 * snapshot as before, and a call that comes while it runs joins it. A failure is recorded on the record as any
 * refresh's is, and holds the next one off for the usual 30 s.
 */
export function warmList(ctx: ObjectOpContext, r: ConnectionRecord): void {
  if (r.list === null || listedReads(r).length === 0 || !shouldRefreshForRead(r, ctx.now())) return
  refreshIfStale(ctx, { forRead: true }).catch(() => log('hub_internal', { accountId: ctx.accountId, code: 'warm_list_failed' }))
}

/** Inside the object: the record's listable read tools, or the one asked for, as stored (no upstream request is waited on: `warmList`). */
export async function readToolsOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<ReadSet>> {
  const parsed = OneToolSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const r = await shownNow(ctx)
  if (!r) return err('unknown_tool')
  warmList(ctx, r)
  return ok(readToolsOf(r, parsed.data.hubName))
}

const ReadCallSchema = z.strictObject({
  hubName: z.string().regex(HUB_TOOL_NAME),
  args: z.record(z.string(), z.unknown()),
  // a script's read. Only a trusted connection answers one (checked here and at every last check,
  // drift.ts), held to the script's budget (never more than code mode's own caps), and charged the bytes it read before
  // any shaping.
  trustedOnly: z.literal(true).optional(),
  budget: z.strictObject({ bytes: z.int().min(0).max(MAX_READ_BYTES), ms: z.int().min(0).max(DEADLINE_MS) }).optional(),
  // The caller's request id, for the call's span.
  requestId: RequestIdSchema.optional(),
})

/**
 * The argument an `invalid_args` refusal named (call.ts: one the tool doesn't declare, or one breaking the manifest's
 * rule), only when it is a key of the call's own arguments or of the tool's stored schema: never a destination's or a
 * setting's detail, never a server's word. Null for anything else.
 */
export function refusedArgOf(message: string, args: Record<string, unknown>, schema: Record<string, unknown>): string | null {
  const prefix = 'invalid arguments: '
  if (!message.startsWith(prefix)) return null
  const arg = message.slice(prefix.length)
  if (!REFUSED_ARG.test(arg)) return null
  const declared = typeof schema.properties === 'object' && schema.properties !== null && Object.hasOwn(schema.properties, arg)
  return Object.hasOwn(args, arg) || declared ? arg : null
}

/** What a read that carries a quote is refused with, for the agent to act on: said here, so a script's call reads it too. */
export const QUOTE_NEEDS_OK = "it carries a quote, so it would spend, and only a call a person approved may. Nothing was sent; don't retry. If one of your actions takes the quote, use that: it asks the person first. If none does, tell the person an admin can set this tool to Needs approval in Tools"

/**
 * Inside the object: one read by our name. A name that isn't a confirmed, unhidden read tool of this record now answers
 * `unknown_tool` before anything is sent; the rest is connectionCall's (through `callFresh`).
 * A script's read: an untrusted connection answers `unknown_tool` too (it isn't in a script's `tools`); the
 * answer and a refusal carry `bytes`, what the call read off the wire; the display cap (MAX_RESULT_BYTES, past which the
 * answer is cut) is for direct reads only (the budget caps a script's).
 */
export async function readCallOp(ctx: ObjectOpContext, raw: unknown): Promise<ConnectionReadResult> {
  const parsed = ReadCallSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const { hubName, args, trustedOnly, budget, requestId } = parsed.data
  const r = await shownNow(ctx)
  if (!r) return err('unknown_tool')
  const tool = r.tools.find(t => t.hubName === hubName)
  if (!tool || !listsRead(r, hubName)) return err('unknown_tool', hubName)
  if (trustedOnly && !r.trusted) return err('unknown_tool', hubName)
  const res = await callFresh(ctx, { kind: 'read', tool: tool.name, args, ...(ctx.as !== undefined ? { as: ctx.as } : {}), ...(trustedOnly ? { trustedOnly } : {}), ...(budget ? { budget } : {}), ...(requestId !== undefined ? { requestId } : {}) })
  // Our code and our name only: a refusal's own detail can name a destination or a server's word. One exception: an
  // argument the call sent or the tool declares, named so the model can fix it (`refusedArgOf`).
  if (!res.ok) {
    const arg = res.error.code === 'invalid_args' ? refusedArgOf(res.error.message, args, tool.inputSchema) : null
    const why = arg !== null ? `argument ${arg}` : res.error.code === 'write_refused' && carriesQuote(args) ? QUOTE_NEEDS_OK : null
    return { ...err(res.error.code, why === null ? hubName : `${hubName}; ${why}`, res.error.retryAfterMs), ...(budget ? { bytes: res.bytes ?? 0 } : {}) }
  }
  if (res.value.kind !== 'read') return err('internal', hubName)
  // A script reads data, never a server's error words: its tool error stays a refusal (the bytes it read are charged).
  if (budget && res.value.isError) return { ...err('upstream_rejected', hubName), ...{ bytes: res.value.bytes ?? 0 } }
  const answer: ConnectionReadAnswer = {
    texts: res.value.result.content.map(p => p.text),
    ...(res.value.structured !== undefined ? { structuredContent: res.value.structured } : {}),
    dropped: res.value.dropped,
    ...(res.value.isError ? { isError: true as const } : {}),
  }
  if (budget) return ok({ ...answer, bytes: res.value.bytes ?? 0 })
  // a direct read past the cap is cut (its last text part says how much was left out), never refused whole.
  const cut = cutConnectionAnswer(answer, MAX_RESULT_BYTES)
  if (cut === null) return err('result_too_large', `${hubName}; ${CONNECTION_TOO_LARGE}`)
  // The links and the media ride beside the answer, never in it: a cut answer keeps them (each was a whole value of what
  // the server sent), and a script's read (above) carries none (a script's output is not a tool's answer).
  const { links, media } = res.value
  return ok({ ...cut, ...(links !== undefined ? { links } : {}), ...(media !== undefined ? { media } : {}) })
}

const ReadSetSchema = z.strictObject({
  accountId: z.string(),
  trusted: z.boolean(),
  tools: z.array(z.strictObject({ hubName: z.string().regex(HUB_TOOL_NAME), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) })),
})
const MediaSchema = z.strictObject({ hosts: z.array(z.string().max(253)).min(1).max(16), urls: z.array(z.string().max(MEDIA_MAX_URL_CHARS)).min(1).max(MEDIA_MAX_URLS), cut: z.int().min(1).optional() })
const ReadAnswerSchema = z.strictObject({ texts: z.array(z.string()), structuredContent: z.record(z.string(), z.unknown()).optional(), dropped: z.int().min(0), isError: z.literal(true).optional(), links: z.array(z.string().max(TOOL_LINK_MAX_CHARS)).max(TOOL_LINKS_MAX).optional(), media: MediaSchema.optional(), bytes: z.int().min(0).optional() })
const ReadBytesSchema = z.int().min(0)
const WhyAnswerSchema = z.enum(['sign_in_again', 'needs_key', 'paused', 'tool_gone', 'write_now']).nullable()

const toolsOf = (set: ReadSet): ConnectionReadTool[] =>
  set.tools.map(t => ({ name: t.hubName, accountId: set.accountId, trusted: set.trusted, description: t.description, inputSchema: t.inputSchema }))

/**
 * One object's read set; null when it has nothing to list for `as` (no record yet, or someone else's personal connection:
 * its object answers `unknown_tool` to `as`, quietly); SKIPPED when it couldn't be read now (logged with our code; the
 * list goes on without it, and says it is short). In the whole list (no `hubName`), an object that hasn't answered by
 * LIST_DEADLINE_MS is skipped the same way; the per-call check for one name (`hubName`) asks for that tool alone and
 * waits, since that call can't go on without its answer.
 */
async function readSetOf(deps: ConnectionGatewayDeps, accountId: string, as: string | undefined, hubName?: string): Promise<ReadSet | null | typeof SKIPPED> {
  let code: HubErrorCode | 'shape' | 'timeout' = 'internal'
  try {
    const answer = settledAnswer(deps.object(accountId).connectionOp(accountId, READ_TOOLS, hubName === undefined ? {} : { hubName }, as))
    const r = hubName === undefined ? await beforeListDeadline(answer) : await answer
    if (r === LIST_TIMED_OUT) {
      code = 'timeout'
    } else if (r.ok) {
      const set = ReadSetSchema.safeParse(r.value)
      if (set.success && set.data.accountId === accountId) return set.data
      code = 'shape'
    } else {
      // No record (a remove that tombstoned it before the index entry left) or not listed yet: nothing to list, quietly.
      if (r.error.code === 'unknown_tool' || r.error.code === 'not_configured') return null
      code = r.error.code
    }
  } catch {
    code = 'internal'
  }
  log('hub_internal', { accountId, code: `connection_read_skipped_${code}` })
  return SKIPPED
}

/** A connection `readSetOf` couldn't read now: the list goes on without it. */
const SKIPPED: unique symbol = Symbol('skipped')
const readable = (set: ReadSet | null | symbol): set is ReadSet => set !== null && set !== SKIPPED

/**
 * The ReadGateway's half for connections, over the gateway's deps (the index and each connection's object), for one
 * call's acting member (`as`, the scope's `actingMemberId`). Every object is asked as `as`, so a personal connection is
 * listed, read, scripted and proposed to only for its owner; absent, for no one. A connection in `off` (switched off for
 * the run's message) is none of those, and its object is never asked.
 */
export function connectionReads(
  deps: ConnectionGatewayDeps, as: string | undefined, off: ReadonlySet<string> = new Set(), requestId?: string, onShort?: () => void,
): Required<ConnectionReads> {
  return {
    async list(name) {
      if (name !== undefined) {
        // The per-call check: exactly one object, the one the name's slug names.
        const slug = slugOfName(name)
        if (slug === null || off.has(`mcp:${slug}`)) return []
        const set = await readSetOf(deps, `mcp:${slug}`, as, name)
        return readable(set) ? toolsOf(set).filter(t => t.name === name) : []
      }
      let listed: Awaited<ReturnType<ReturnType<ConnectionGatewayDeps['index']>['indexList']>>
      try {
        listed = await settledAnswer(deps.index().indexList())
      } catch {
        log('hub_internal', { code: 'connection_index_unreadable' })
        onShort?.()
        return []
      }
      if (!listed.ok) {
        log('hub_internal', { code: `connection_index_unreadable_${listed.error.code}` })
        onShort?.()
        return []
      }
      const asked = listed.value.filter(e => !off.has(e.accountId))
      const started = Date.now()
      const timed = await Promise.all(asked.map(async e => ({ accountId: e.accountId, set: await readSetOf(deps, e.accountId, as), ms: Date.now() - started })))
      const sets = timed.map(t => t.set)
      // One line per list naming the connection that held it up longest (a skipped one included), never one per connection.
      const slowest = timed.reduce<(typeof timed)[number] | null>((a, t) => (a === null || t.ms > a.ms ? t : a), null)
      if (slowest !== null) log('hub_connection_list', { accountId: slowest.accountId, ms: slowest.ms, connections: asked.length, ...(requestId !== undefined ? { requestId } : {}) })
      // A connection skipped for now (too slow, or unreadable) makes the list short of its tools: the caller hears it, so
      // a short list is never kept as the whole one (contract.ts `ListToolsResult.partial`).
      if (sets.includes(SKIPPED)) onShort?.()
      // Every connection together within one answer's room (list-budget.ts): one past it is listed cut, never left out.
      return withinListRoom(sets.flatMap(s => (readable(s) ? [toolsOf(s)] : [])))
    },
    async call(name, args, opts = {}) {
      const slug = slugOfName(name)
      if (slug === null || off.has(`mcp:${slug}`)) return err('unknown_tool')
      const accountId = `mcp:${slug}`
      const req = { hubName: name, args, ...(opts.trustedOnly ? { trustedOnly: true } : {}), ...(opts.budget ? { budget: opts.budget } : {}), ...(requestId !== undefined ? { requestId } : {}) }
      const r = (await settledAnswer(deps.object(accountId).connectionOp(accountId, READ_CALL, req, as))) as ConnectionReadResult
      if (!r.ok) {
        // A script's refusal keeps the bytes it read, as a count only; every other field is the object's HubResult.
        const bytes = ReadBytesSchema.safeParse(r.bytes)
        return { ok: false, error: r.error, ...(opts.budget && bytes.success ? { bytes: bytes.data } : {}) }
      }
      const answer = ReadAnswerSchema.safeParse(r.value)
      return answer.success ? ok(answer.data) : err('internal', 'read_answer')
    },
    // The per-call check found nothing: why, from the one object the name's slug names. Null for anything it can't
    // say (no such read tool, a connection switched off for the message, someone else's, or an object that can't answer).
    async whyNotListed(name) {
      const slug = slugOfName(name)
      if (slug === null || off.has(`mcp:${slug}`)) return null
      const accountId = `mcp:${slug}`
      let r: HubResult<unknown>
      try {
        r = await settledAnswer(deps.object(accountId).connectionOp(accountId, WHY_NOT_LISTED, { hubName: name }, as))
      } catch {
        log('hub_internal', { accountId, code: 'why_not_listed_unreadable' })
        return null
      }
      if (!r.ok) return null
      const why = WhyAnswerSchema.safeParse(r.value)
      if (!why.success) {
        log('hub_internal', { accountId, code: 'why_not_listed_answer' })
        return null
      }
      return why.data === null ? null : { why: why.data, source: accountId }
    },
    // a script's write proposal names a confirmed write of a live, unpaused connection, read from
    // the one object its slug names (write.ts `writeToolsOp`: the stored snapshot, never upstream). Anything else: null.
    async writeTool(name) {
      const slug = slugOfName(name)
      if (slug === null || off.has(`mcp:${slug}`)) return null
      const accountId = `mcp:${slug}`
      // As readSetOf, an object that can't answer is no write (logged), never an error into the script.
      // A try around the whole call, so a throw before the promise exists is caught too.
      let r: { ok: boolean; value?: unknown }
      try {
        r = (await settledAnswer(deps.object(accountId).connectionOp(accountId, WRITE_TOOLS, { hubName: name }, as))) as { ok: boolean; value?: unknown }
      } catch {
        log('hub_internal', { accountId, code: 'write_tools_unreadable' })
        return null
      }
      if (!r.ok) return null
      const listed = z.array(WriteToolInfoSchema).safeParse(r.value)
      if (!listed.success) {
        log('hub_internal', { accountId, code: 'write_tools_answer' })
        return null
      }
      return listed.data.find(t => t.hubName === name && t.accountId === accountId) ?? null
    },
  }
}
