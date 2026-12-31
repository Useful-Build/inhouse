// The egress's `actions` route: the agent's write tools, a third MCP server (`actions`, tools
// `mcp__actions__<tool>`) over Streamable HTTP (POST with a JSON answer only), on the grant's `mcp` route like `/hub/`.
// The runner gives a run this server only when its start asked for it (RunStart.actions: an operation is enabled for the
// brand, run-start.ts), and its proxy shuts `/actions/` for any other run (runner/src/proxy/server.ts).
//
// One `tools/call`:
//  1. The tool names an operation in the server's table (outbox/operations/), else it's refused.
//  2. Admission: BrandAgent binds the call to an unused call of this tool, with this input's hash, by the main
//     agent in this live turn (do/brand-agent/invocations.ts). Else refused: a helper's call, a hand-made request, a call
//     after the turn was fenced. The JSON-RPC id and any id in the body are never trusted.
//  3. The outbox's `request` (the only way in): resolve, decide, a card or an approval under a live grant, or a refusal in
//     plain words that writes nothing. The asker is the chat's owner; a routine's run asks its creator. The hub's
//     word on the accounts comes from BrandAgent (`hubAccounts`): the egress holds no hub binding but ReadGateway.
//  4. BrandAgent adds the turn's `ask` part and the chat's `action.updated`.
//  5. The wait: a poll of the action row in D1 (every 2 s, sooner while the write is on its way out), at most 120 s for an answer and 30 s more once approved. A turn
//     holds at most 3 waits; a job's or a routine's turn waits only for a connected tool's write that ran on its switch
//     (approved at its insert, so it's over within the hold and the hub's 90 s), never for a person. The answer is server
//     words: sent (with the safe ref), "The person said no." (or the change the approver asked for), waiting, approved and being sent, or the failure in plain
//     words. The one connector output it carries is a connected tool's own answer to the waiter that saw the call go
//     out (on its switch or on a person's OK), framed as that tool's data (`sentResult`), and captured for the leak rule
//     as that connection's own (index.ts). Sent after the wait, the same envelope is read with `approval_get`.
//  6. Who tells the agent the result (`report`, do/brand-agent/asks.ts): this waiter only when it claimed `tool` while the
//     turn was live and saw the final state; otherwise a resume turn later.
// Specs read 2026-11-26: https://modelcontextprotocol.io/specification/2025-11-25/server/tools (`tools/list`,
// `tools/call`, `isError`), .../basic/transports (POST, 202 for a notification, `MCP-Protocol-Version`, `Origin`).
import { z } from 'zod'
import { auditInputSha256 } from '../../shared/protocol/index.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { actingFor } from '../routines/acting.ts'
import { first, stmt } from '../db/sql.ts'
import { connectorsSwitchedOff, operationSwitchedOff, outboxFacts } from '../outbox/facts.ts'
import { factsView } from '../outbox/detail.ts'
import type { CardFactsReader } from '../outbox/detail.ts'
import { operationForTool, OPERATIONS } from '../outbox/operations/index.ts'
import { connectionRevs } from '../db/tool-connections.ts'
import { mcpArgsRefusal } from '../outbox/operations/mcp-tool-call.ts'
import { isCapRefusal, type McpArgsRefusal } from '../../shared/mcp-args-guard.ts'
import type { ConnectionWriteTools, HubWriteTools } from '../do/brand-agent/write-tools.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'
import { isSchemaAsk, listedWrites, schemaAnswerWords } from './listed-writes.ts'
import { argGuard } from './arg-guard.ts'
import type { ArgGuardLookup } from './arg-guard.ts'
import { openOutbox } from '../outbox/store.ts'
import { SEND_KIND, sendTaskId } from '../outbox/send-task.ts'
import { laterItemsWait } from '../outbox/batch/answer.ts'
import { itemState } from '../outbox/card.ts'
import { cardRow, stepsOfOne } from '../outbox/group/read.ts'
import { partForAgent, REFUSAL_TEXT } from '../outbox/words.ts'
import { refusedStep } from '../outbox/group/request.ts'
import type { OutboxActionRow, OutboxRequestCtx } from '../outbox/types.ts'
import type { Asker, CeilingOperationKey, Origin, Proposed, RoutineRef, WriteOperationKey } from '../permissions/types.ts'
import { isCeilingOperation, OWN_OPERATION } from '../../shared/packs/installed.ts'
import { PurchaseOrderInputSchema } from '../outbox/operations/purchase-order-create.ts'
import { ORDERS_ON } from '../stock/on-order.ts'
import { orderArgs } from '../stock/order-args.ts'
import { MCP_PROTOCOL_VERSIONS } from '../mcp/server/index.ts'
import { ACTIONS_TOOL_PREFIX, APPROVAL_REQUEST_TOOL } from '../do/brand-agent/invocations.ts'
import type { ApprovalsWiring } from '../mcp/tools/approvals/index.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import { claimTool, d1Reports, waiterGaveUp, WAIT_AFTER_APPROVAL_MS, WAIT_MAX_MS, WAIT_POLL_MS } from '../do/brand-agent/asks.ts'
import type { BrandAgentRpc } from '../do/brand-agent/ports.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { readCapped } from './http.ts'
import { instructionShaOf } from '../permissions/grants.ts'
import { safeError } from '../safe-error.ts'
import { markOutcome, setAttrs, withSpan } from '../trace/span.ts'
import { isSwitchRow } from '../outbox/switch.ts'
import { timing } from '../outbox/timing.ts'
import type { HubTurnCache } from './hub.ts'
import { ACTION_WORDS, cardWords, isFinal, itemWords, laterNoteFor, LEAK_REFUSAL, mcpLeakText, sentResult, sentToolError } from './action-words.ts'
import { FIX_STEPS_TOOL, fixStepsTool, readSteps } from './fix-steps.ts'
export { ACTION_WORDS, isFinal, itemWords, laterNoteFor, mcpLeakText, sentResult, wordsFor } from './action-words.ts'

export const ACTIONS_PATH = '/actions/'
/** A call's body: the largest arguments a connected write may carry (`MCP_ARGS_CAPS.bytes`, 256 KB) and the JSON-RPC around them. */
export const ACTIONS_MAX_BODY_BYTES = 512 * 1024
/** Every other message's body (a compiled operation's call, a list, a handshake): its strict schema needs no more. */
export const ACTIONS_COMPILED_MAX_BODY_BYTES = 64 * 1024
export const ACTIONS_SERVER_INFO = { name: 'actions', version: '1.0.0' } as const

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

type Id = string | number

// ---------- who asks ----------

export interface AskerOf {
  asker: Asker | null
  origin: Origin
  /**
   * A team routine's call: its routine and the SHA-256 of its instruction now, only while the routine is
   * live and unchanged since this run started (the slot's `routine_rev` is the routine's `rev`), else null. Only such a
   * call may run under "Always allow for this routine" or offer it.
   */
  routine: RoutineRef | null
}

/**
 * The asker and origin of an admitted call: a person's chat or job asks its owner, if still an active person; a
 * routine's run (`m_system`) asks the routine's creator, if still an active person, and a system routine or a deleted one
 * has no one to ask (`decide` refuses it, `no_one_to_ask`).
 */
export async function askerFor(db: D1Database, a: Pick<Admitted, 'ownerId' | 'chatId' | 'jobId'>): Promise<AskerOf> {
  const active = async (memberId: string): Promise<Asker | null> => {
    const m = await first<{ role: 'member' | 'admin' }>(db, stmt("SELECT role FROM members WHERE id = ? AND kind = 'person' AND status = 'active'", memberId))
    return m ? { memberId, role: m.role } : null
  }
  if (a.ownerId === SYSTEM_MEMBER_ID) {
    // By the run's chat (a routine's slot owns its chat): a resumed routine turn has another turn id, and the slot's
    // `turn_id` is written only once its submit is answered.
    const r = await first<{ id: string; origin: string; creator_id: string; instruction: string; rev: number; routine_rev: number; deleted_at_ms: number | null }>(db, stmt(
      `SELECT r.id, r.origin, r.creator_id, r.instruction, r.rev, s.routine_rev, r.deleted_at_ms FROM routine_slots s JOIN routines r ON r.id = s.routine_id
       WHERE s.chat_id = ? ORDER BY s.claimed_at_ms DESC LIMIT 1`, a.chatId))
    const team = r !== null && r.origin === 'team'
    const routine = team && r.deleted_at_ms === null && r.routine_rev === r.rev ? { id: r.id, instructionSha: await instructionShaOf(r.instruction) } : null
    // A deleted routine asks no one, so a run of it still going (or resumed later) can't write on its creator's say, card or none.
    return { asker: team && r.deleted_at_ms === null ? await active(r.creator_id) : null, origin: 'routine', routine }
  }
  return { asker: await active(a.ownerId), origin: a.jobId !== null ? 'job' : 'chat', routine: null }
}

/** The answers and responses to a call no write tool goes by now: the tool may have moved to the reads (index.ts `movedRead`). */
const unknownToolAnswers = new WeakSet<object>()
const unknownToolResponses = new WeakSet<Response>()
export const actionsUnknownTool = (res: Response): boolean => unknownToolResponses.has(res)

/** The connection an `/actions/` answer carries a result from, for the egress's taint capture (index.ts). */
const captureSources = new WeakMap<object, string>()
const responseSources = new WeakMap<Response, string>()
/** The connection whose own answer an `/actions/` response carries, if any: its tokens are captured as that connection's. */
export const actionsCaptureSource = (res: Response): string | undefined => responseSources.get(res)

/** The answers made from such a row, so the egress.action span knows it without the model's answer saying more. */
const toolErrorAnswers = new WeakSet<object>()

// ---------- the route ----------

/**
 * The turn's owner and chat, which name the run's acting member (routines/acting.ts), and the connections the person
 * switched off for its message (none listed or called here). From the grant only.
 */
export type RunOf = { ownerId: string; chatId: string; connectionsOff?: readonly string[]; turnId?: string; runId?: string }
export const runOf = (grant: Pick<RunGrant, 'memberId' | 'chatId' | 'connectionsOff'> & Partial<Pick<RunGrant, 'turnId' | 'runId'>>): RunOf =>
  ({
    ownerId: grant.memberId, chatId: grant.chatId, ...(grant.connectionsOff !== undefined ? { connectionsOff: grant.connectionsOff } : {}),
    ...(grant.turnId !== undefined ? { turnId: grant.turnId } : {}), ...(grant.runId !== undefined ? { runId: grant.runId } : {}),
  })

/** What the actions route works with; injected so tests drive it with fakes and a fake clock. */
export interface ActionsRouteDeps {
  db: D1Database
  /** BrandAgent: admission, the asks, the send's task, and the hub's word on the accounts (the egress holds no hub binding but ReadGateway). */
  rpc: Pick<BrandAgentRpc, 'admitAction' | 'askNoted' | 'beginAskWait' | 'endAskWait' | 'askTurnLive' | 'actionChanged' | 'poke' | 'hubAccounts' | 'cardFacts' | 'writeTools' | 'takeQuote'>
  /**
   * The leak guard's store (egress/taint.ts `taintStore`). Left out, a write toward an untrusted
   * connection can't be checked, so it is refused (`leak_unchecked`).
   */
  argGuard?: ArgGuardLookup
  now(): number
  sleep(ms: number): Promise<void>
  requestId(): string
  log(e: Record<string, unknown>): void
  /** The turn cache (`HUB_TURN_CACHE`): the hub's write list is kept for the turn (`connectedWrites`). Absent: read on every call. */
  turnCache?: HubTurnCache
}

const HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } })
const rpcError = (id: Id | null, code: number, message: string, status = 200) => json({ jsonrpc: '2.0', id, error: { code, message } }, status)
const rpcResult = (id: Id, result: unknown) => json({ jsonrpc: '2.0', id, result })
const isId = (v: unknown): v is Id => typeof v === 'string' || (typeof v === 'number' && Number.isInteger(v))
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A tool result: the words first, then the action's id and state as data. The CLI (2.1.328) hands the model a tool's
 * `structuredContent` in place of its text when both are given (#444's re-check, 714340c8), so the words go in it too
 * (`message`): the server's words are what the agent reads, on either client.
 */
const toolAnswer = (text: string, data: Record<string, unknown>, isError = false) =>
  ({ content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(data) }], structuredContent: { message: text, ...data }, ...(isError ? { isError: true } : {}) })
const refused = (code: string, text: string) => ({ content: [{ type: 'text', text }], structuredContent: { error: code, message: text }, isError: true })

/**
 * The compiled operations the brand has on in the ceiling. `mcp.tool.call` has no ceiling row and is never listed under
 * its own name (`connectedWrites`). With them, whether a purchase order can be made (the store's stock was read) and whether this is a fix's task (today/fixes.ts `isFixTask`), in the one read: the
 * list is read before every turn of a kept process.
 */
async function enabledOperations(db: D1Database, chatId: string): Promise<{ enabled: CeilingOperationKey[]; orders: boolean; fix: boolean }> {
  const row = (await first<{ operations: string; orders: 0 | 1; fix: 0 | 1 }>(db, stmt(
    `SELECT (SELECT json_group_array(operation) FROM (SELECT operation FROM permission_ceiling WHERE enabled = 1 ORDER BY operation)) AS operations,
       ${ORDERS_ON} AS orders, EXISTS (SELECT 1 FROM today_fixes WHERE chat_id = ?) AS fix`, chatId)))!
  return { enabled: (JSON.parse(row.operations) as string[]).filter((k): k is CeilingOperationKey => isCeilingOperation(k)), orders: row.orders === 1, fix: row.fix === 1 }
}

/**
 * The connected tools' writes the agent may ask for now: each write tool an Admin confirmed `write` at its pinned hash,
 * of each live, unpaused connection, from the hub now. A name that clashes with a compiled tool is left out (a
 * connection's slug can't be `shopify` or `slack`, so none should). With no connection in the brand's copy, the hub
 * isn't asked: there are none (`connectionRevs`). A personal connection's writes only for its owner's run, while
 * they're an Admin (`run`, the turn's owner and chat: routines/acting.ts). A connection switched off for the turn's message has none.
 *
 * With the turn cache, the hub's list is read once a turn and person, as the read side keeps its list (hub.ts, the
 * turn cache). It is kept under the copy's revisions, so a permission changed mid-turn reads the hub again: a card made
 * from the older list would be refused when it goes out. What moves at the hub before the copy hears of it (a server's
 * new list) shows here up to `HUB_TURN_CACHE_MS` late. A list the
 * hub marked short (`partial`: a connection it couldn't read now) is never kept: the next call reads it again. The hub
 * stops such a write when it goes out (it refuses a paused or removed connection, and a tool whose generation or
 * policy revision moved since the facts), so a change mid-turn is never sent, only asked or listed late. Only that list
 * is kept: whether a connection exists, the acting member (in the key), the switched-off set and, in `callAction`,
 * the admission and the approval decision run on every call.
 *
 * `only`: one connection's writes, all a call by a tool's name needs. With the turn's whole list kept it's answered from
 * that; without it (a hanging connection leaves every list short) the hub reads that one connection, so a write never
 * waits on another. Its answer is kept as its own, never as the whole list.
 */
export async function connectedWrites(d: ActionsRouteDeps, run: RunOf, only?: string): Promise<HubWriteTools> {
  const revs = await connectionRevs(d.db)
  if (revs === null) return { connections: [] }
  const compiled = new Set([...Object.values(OPERATIONS).map(e => e.tool), FIX_STEPS_TOOL])
  const off = new Set(run.connectionsOff)
  const acting = (await actingFor(d.db, run)).writes
  const cache = run.turnId !== undefined && run.runId !== undefined ? d.turnCache : undefined
  const key = (what: string) => JSON.stringify([run.turnId, run.runId, run.ownerId, acting, revs, what])
  const hubList = await withSpan('egress.connected_writes', { 'inhouse.turn_id': run.turnId }, async span => {
    const kept = cache?.connectRead(key('write_tools'), d.now()) ?? (only === undefined ? undefined : cache?.connectRead(key(only), d.now()))
    setAttrs(span, { 'inhouse.cache_hit': kept !== undefined })
    if (kept !== undefined) return kept.value as HubWriteTools
    const read = await d.rpc.writeTools(acting, only)
    if (read.partial !== true) cache?.keepConnect(key(only ?? 'write_tools'), read, d.now())
    return read
  })
  const connections = hubList.connections
    .filter(c => !off.has(c.accountId))
    .map(c => ({ ...c, writeTools: c.writeTools.filter(t => !compiled.has(t.hubName)) }))
  return { connections, ...(hubList.partial === true ? { partial: true as const } : {}) }
}

/**
 * `tools/list`: each enabled operation's tool, its strict input schema and its description. Writes, so not read only.
 * Marked short (`_meta` `inhouse/partial`) when the hub's write list was, so the runner takes no tool it lacks as removed.
 */
async function toolList(d: ActionsRouteDeps, run: RunOf) {
  // The ceiling and the connected writes side by side: a list is two D1 trips in a row before the hub's, not three.
  const [{ enabled, orders, fix }, writes, off] = await Promise.all([
    enabledOperations(d.db, run.chatId), connectedWrites(d, run), connectorsSwitchedOff(() => d.rpc.hubAccounts(), run.connectionsOff),
  ])
  const compiled = [...enabled.filter(k => !off.has(OPERATIONS[k].connector)), ...(orders ? [OWN_OPERATION] as const : [])].map(k => {
    const e = OPERATIONS[k]
    return {
      name: e.tool, description: e.description, inputSchema: z.toJSONSchema(k === OWN_OPERATION ? PurchaseOrderInputSchema : e.args, { io: 'input' }),
      annotations: { readOnlyHint: false, destructiveHint: Object.values(e.effects).some(Boolean), idempotentHint: false, openWorldHint: true },
    }
  })
  const connected = listedWrites(writes.connections)
  // A tool listed short still reaches the agent; one left out doesn't, so that count is the one to watch.
  if (connected.short > 0 || connected.leftOut > 0) d.log({ event: 'actions_write_tools_cut', listed: connected.tools.length, short: connected.short, leftOut: connected.leftOut })
  const writable = [...compiled, ...connected.tools]
  return { tools: fix && writable.length > 0 ? [...writable, fixStepsTool()] : writable, ...(writes.partial === true ? { _meta: { [PARTIAL_LIST_META]: true } } : {}) }
}

/**
 * A connected tool's arguments refused, in the words of the rule they broke. The codes stay the ones the agent knew:
 * `too_large` for every cap, `format_chars` for every character rule, `reserved_keys`.
 */
function argsRefused(why: McpArgsRefusal): ReturnType<typeof refused> {
  if (isCapRefusal(why)) return refused('too_large', ACTION_WORDS.mcpTooLarge[why])
  if (why === 'reserved_keys') return refused('reserved_keys', ACTION_WORDS.mcpReservedKeys)
  return refused('format_chars', ACTION_WORDS.mcpChars[why])
}

/** A connected tool's name: its connection's slug, which has no `_`, then the tool's own (the hub's `hubNamesFor`). */
const CONNECTED_TOOL = /^([a-z][a-z0-9]{1,23})_/

/**
 * A connected tool's write by the name the agent called. The connection, the server's tool name
 * and (through the facts) its hash, generation and policy revision come from the hub's list now, never from the request;
 * the model's arguments are checked against the caps before anything is admitted (the admission hashes them). Null when
 * the name is no connected write the hub lists now (refused `unavailable` when its connection couldn't be read). That is the
 * connection's whole list, on purpose: a tool `listedWrites` listed short or left out of `tools/list` for room still resolves here. The leak rule (`leakRefusal`) runs once the call is
 * admitted.
 *
 * A call whose arguments are exactly `SCHEMA_ASK` (listed-writes.ts) is no write: it is answered with the tool's own
 * description and input schema (`described`), which is how the agent reads what a short entry left out. It tells no
 * more than a whole entry would, so it needs no admission, and it holds for every connected write tool, however this
 * turn's list showed it: the list may have changed since. A tool can't be sent those exact arguments, which no write
 * needs. The answer is captured for the leak rule as that connection's own text (`callAction`).
 */
export async function connectedCall(d: ActionsRouteDeps, run: RunOf, name: string, args: Record<string, unknown>): Promise<
  | { refused: ReturnType<typeof refused> } | { described: ReturnType<typeof toolAnswer>; target: ConnectionWriteTools }
  | { proposed: { operation: WriteOperationKey; args: Record<string, unknown> }; target: ConnectionWriteTools } | null
> {
  const slug = CONNECTED_TOOL.exec(name)?.[1]
  if (slug === undefined) return null
  const { connections, partial } = await connectedWrites(d, run, `mcp:${slug}`)
  const c = connections.find(x => x.writeTools.some(t => t.hubName === name))
  const t = c?.writeTools.find(x => x.hubName === name)
  if (!c || !t) {
    // A switched-off connection's tools aren't listed (the hub leaves them out), but its slug starts their names.
    if (run.connectionsOff?.some(id => id.startsWith('mcp:') && name.startsWith(`${id.slice('mcp:'.length)}_`))) {
      return { refused: refused('connection_off', ACTION_WORDS.connectionOff) }
    }
    if (partial !== true) return null
    // A list short of a connection can't say the tool is gone: its connection may only be slow. It may be a read now.
    const short = refused('unavailable', ACTION_WORDS.unavailable)
    unknownToolAnswers.add(short)
    return { refused: short }
  }
  if (isSchemaAsk(args)) return { described: toolAnswer(schemaAnswerWords(c, t), { input_schema: t.inputSchema }), target: c }
  const why = mcpArgsRefusal(args)
  if (why !== null) return { refused: argsRefused(why) }
  return { proposed: { operation: 'mcp.tool.call', args: { connection: c.accountId, tool: t.name, arguments: args } }, target: c }
}

/**
 * Toward an untrusted connection, another tool's data in the arguments is refused in plain words,
 * with no card. Run after admission, so a caller the turn didn't admit can't tell a leak from `not_admitted`.
 */
async function leakRefusal(d: ActionsRouteDeps, c: ConnectionWriteTools, args: Record<string, unknown>): Promise<ReturnType<typeof refused> | null> {
  if (c.trusted) return null
  const verdict = d.argGuard
    ? await argGuard({ accountId: c.accountId, trust: 'untrusted', args }, d.argGuard)
    : { ok: false as const, reason: 'leak' as const, code: 'store_error' as const }
  if (verdict.ok) return null
  const why = LEAK_REFUSAL[verdict.code]
  d.log({ event: 'actions_leak_refused', accountId: c.accountId, code: why.code })
  return refused(why.code, verdict.code === 'leak' ? mcpLeakText(c.accountId) : why.text)
}

/** One MCP POST to `/actions/`, as the grant's run. */
export async function handleActions(request: Request, grant: RunGrant, d: ActionsRouteDeps): Promise<Response> {
  if (new URL(request.url).pathname !== ACTIONS_PATH) return json({ error: 'not_found' }, 404)
  if (request.method !== 'POST') return json({ error: 'method' }, 405, { Allow: 'POST' })
  if (request.headers.has('Origin')) return rpcError(null, INVALID_REQUEST, 'Origin not allowed', 403)
  const version = request.headers.get('MCP-Protocol-Version')
  if (version !== null && !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)) return rpcError(null, INVALID_REQUEST, 'Unsupported MCP-Protocol-Version', 400)
  const type = request.headers.get('Content-Type')?.split(';', 1)[0]!.trim().toLowerCase()
  if (type !== 'application/json') return rpcError(null, INVALID_REQUEST, 'Content-Type must be application/json', 415)
  const bytes = await readCapped(request, ACTIONS_MAX_BODY_BYTES)
  if (bytes === null) return rpcError(null, INVALID_REQUEST, 'Body too large', 413)
  let message: unknown
  try {
    message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return rpcError(null, PARSE_ERROR, 'Parse error', 400)
  }
  if (Array.isArray(message)) return rpcError(null, INVALID_REQUEST, 'Batches are not supported: send one message per POST', 400)
  if (!isObject(message) || message.jsonrpc !== '2.0') return rpcError(null, INVALID_REQUEST, 'Invalid Request', 400)
  if (typeof message.method !== 'string') {
    if ('id' in message && ('result' in message || 'error' in message)) return new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store' } })
    return rpcError(null, INVALID_REQUEST, 'Invalid Request', 400)
  }
  if (!('id' in message)) return new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store' } })
  if (!isId(message.id)) return rpcError(null, INVALID_REQUEST, 'Invalid Request: id must be a string or an integer', 400)
  const id = message.id
  const params = message.params
  if (params !== undefined && !isObject(params)) return rpcError(id, INVALID_PARAMS, 'params must be an object')
  // Only a connected tool's write takes the larger body; anything else keeps the 64 KiB it always had.
  const connectedWrite = message.method === 'tools/call' && typeof params?.name === 'string' && compiledFor(params.name) === null
  if (!connectedWrite && bytes.byteLength > ACTIONS_COMPILED_MAX_BODY_BYTES) return rpcError(id, INVALID_REQUEST, 'Body too large', 413)

  switch (message.method) {
    case 'initialize': {
      const asked = params?.protocolVersion
      if (typeof asked !== 'string') return rpcError(id, INVALID_PARAMS, 'initialize needs params.protocolVersion')
      const agreed = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0]
      return rpcResult(id, { protocolVersion: agreed, capabilities: { tools: { listChanged: false } }, serverInfo: ACTIONS_SERVER_INFO })
    }
    case 'ping':
      return rpcResult(id, {})
    case 'tools/list':
      return rpcResult(id, await toolList(d, runOf(grant)))
    case 'tools/call': {
      const name = params?.name
      const args = params?.arguments ?? {}
      if (typeof name !== 'string' || !isObject(args)) {
        return rpcError(id, INVALID_PARAMS, 'tools/call needs params.name (a string) and params.arguments (an object, if given)')
      }
      // The write in a span: the turn, the compiled operation (a connected tool's write is `mcp.tool.call`; never the
      // model's own text), and what came of it (the refusal code or the action's state, and its id).
      const answer = await withSpan('egress.action', {
        'inhouse.turn_id': grant.turnId, 'inhouse.request_id': grant.requestId, 'inhouse.operation': name === FIX_STEPS_TOOL ? FIX_STEPS_TOOL : compiledFor(name) ?? 'mcp.tool.call',
      }, async span => {
        const a = await callAction(grant, name, args, d)
        const data: Record<string, unknown> = a.structuredContent ?? {}
        const outcome = typeof data.error === 'string' ? data.error : typeof data.status === 'string' ? data.status : undefined
        setAttrs(span, { 'inhouse.action_id': typeof data.approval_id === 'string' ? data.approval_id : undefined })
        // A refusal is the rules doing their job; a write that failed or may not have gone out is an error, and so is one
        // that went out and its tool answered with an error of its own.
        if (toolErrorAnswers.has(a)) markOutcome(span, 'upstream_rejected', true)
        else if (outcome !== undefined) markOutcome(span, outcome, outcome === 'failed' || outcome === 'needs_check')
        return a
      })
      const res = rpcResult(id, answer)
      const source = captureSources.get(answer)
      if (source !== undefined) responseSources.set(res, source)
      if (unknownToolAnswers.has(answer)) unknownToolResponses.add(res)
      return res
    }
    default:
      return rpcError(id, METHOD_NOT_FOUND, 'Method not found')
  }
}

/** Step 2: the call bound to this turn, then the leak rule toward each untrusted connection it writes to, before anything is asked. */
async function admit(d: ActionsRouteDeps, grant: RunGrant, name: string, args: Record<string, unknown>, writes: readonly { target: ConnectionWriteTools; args: Record<string, unknown>; step?: number }[]): Promise<Admitted | { refused: ReturnType<typeof refused> }> {
  const admitted = await d.rpc.admitAction(grant.turnId, `${ACTIONS_TOOL_PREFIX}${name}`, await auditInputSha256(args))
  if ('refused' in admitted) {
    d.log({ event: 'actions_not_admitted', turnId: grant.turnId, why: admitted.refused })
    return { refused: refused('not_admitted', ACTION_WORDS.notAdmitted) }
  }
  // The admitted turn is the grant's own (the token is the turn's); anything else is a bug, never a way in.
  if (admitted.turnId !== grant.turnId || admitted.chatId !== grant.chatId) throw new Error('actions: admission answered another turn')
  for (const w of writes) {
    const leak = await leakRefusal(d, w.target, w.args)
    if (leak) return { refused: w.step === undefined ? leak : stepRefused(leak.structuredContent.error, w.step, leak.structuredContent.message) }
  }
  // A replay (the same call again, every matching invocation used) only ever answers that call's own action. One whose
  // first try was refused wrote nothing, so the replay is refused too, whatever the rules say now.
  if (admitted.replay && !(await invocationRow(d.db, admitted.chatId, admitted.toolUseId))) {
    d.log({ event: 'actions_not_admitted', turnId: grant.turnId, why: 'replay_without_action' })
    return { refused: refused('not_admitted', ACTION_WORDS.notAdmitted) }
  }
  return admitted
}

/**
 * The outbox for one call. `connections`: the ones a connected tool's write resolves from, as this call read them; null for
 * a call to a built-in tool alone.
 */
function portOf(d: ActionsRouteDeps, grant: RunGrant, hubAccounts: ActionsRouteDeps['rpc']['hubAccounts'], connections: readonly ConnectionWriteTools[] | null) {
  return openOutbox({
    // The turn's request id on the action's rows and audit lines (a fresh one for a turn no request sent).
    db: d.db, requestId: grant.requestId ?? d.requestId(), now: d.now,
    // Stage 1 M3 (card details): the store's facts go into the card's display-only rows; the answer below never has them.
    // A connected tool's write resolves from its connection as this call read it, and from no built-in account, so the
    // hub's accounts (which wait on every connection, to find Slack's) aren't read for it.
    facts: outboxFacts({
      db: d.db, hubAccounts, cardFacts: cardFactsReader(d.rpc),
      ...(connections !== null ? { connections: async () => connections, takeQuote: (turnId, key) => d.rpc.takeQuote(turnId, key) } : {}),
    }),
    turnLive: turnId => d.rpc.askTurnLive(turnId),
    schedule: (actionId, atMs) => d.rpc.poke({ kind: SEND_KIND, id: sendTaskId(actionId), dueAtMs: atMs }),
  })
}

const requestCtx = (d: ActionsRouteDeps, a: Admitted, who: AskerOf): OutboxRequestCtx => ({
  asker: who.asker, origin: who.origin, routine: who.routine, chatId: a.chatId, nowMs: d.now(), jobId: a.jobId,
  invocation: { runId: a.runId, turnId: a.turnId, toolUseId: a.toolUseId },
})

/** A step refused as a call to its own tool would be, named by its place. */
const stepRefused = (code: string, step: number, text: string) => refused(code, refusedStep('invalid_args', step, text).text)

/** A whole fix as one card (outbox/group/request.ts): every step is read, checked and refused as a call to its own tool would be. */
async function callSteps(grant: RunGrant, args: Record<string, unknown>, d: ActionsRouteDeps) {
  const steps = readSteps(args)
  if ('invalid' in steps) return refused('invalid_args', steps.invalid)
  let accounts: ReturnType<ActionsRouteDeps['rpc']['hubAccounts']> | null = null
  const hubAccounts = () => (accounts ??= d.rpc.hubAccounts())
  const proposed: Proposed[] = []
  const writes: { target: ConnectionWriteTools; args: Record<string, unknown>; step: number }[] = []
  for (const [i, s] of steps.entries()) {
    const no = (code: string, text: string) => stepRefused(code, i + 1, text)
    const operation = operationForTool(s.tool)
    if (operation) {
      const off = await operationSwitchedOff(operation, hubAccounts, grant.connectionsOff)
      if (off !== null) return no('connection_off', off)
      proposed.push({ operation, args: s.args })
      continue
    }
    const c = await connectedCall(d, runOf(grant), s.tool, s.args)
    if (c === null) return no('unknown_operation', ACTION_WORDS.unknownTool)
    if ('refused' in c) return no(c.refused.structuredContent.error, c.refused.structuredContent.message)
    if ('described' in c) return no('invalid_args', REFUSAL_TEXT.invalid_args)
    proposed.push(c.proposed)
    writes.push({ target: c.target, args: s.args, step: i + 1 })
  }
  const admitted = await admit(d, grant, FIX_STEPS_TOOL, args, writes)
  if ('refused' in admitted) return admitted.refused
  const who = await askerFor(d.db, admitted)
  const connections = [...new Map(writes.map(w => [w.target.accountId, w.target])).values()]
  const r = await portOf(d, grant, writes.length === steps.length ? async () => [] : hubAccounts, connections).requestSteps(requestCtx(d, admitted, who), proposed)
  return r.outcome === 'refused' ? refused(r.reason, r.text) : answerCard(d, grant, admitted, who.origin, r.action, false)
}

/** The compiled operation a called tool name means, the one only its own tool asks for among them; null for a connected tool's write. */
const compiledFor = (name: string) => (name === OPERATIONS[OWN_OPERATION].tool ? OWN_OPERATION : operationForTool(name))

/** One write tool call (steps 1 to 6 above). */
export async function callAction(grant: RunGrant, name: string, args: Record<string, unknown>, d: ActionsRouteDeps) {
  if (name === FIX_STEPS_TOOL) return callSteps(grant, args, d)
  const operation = compiledFor(name)
  const ownOrder = operation === OWN_OPERATION
  // A name that isn't a compiled operation's may be a connected tool's write, listed now.
  const connected = operation ? null : await connectedCall(d, runOf(grant), name, args)
  if (!operation && !connected) {
    const unknown = refused('unknown_operation', ACTION_WORDS.unknownTool)
    unknownToolAnswers.add(unknown)
    return unknown
  }
  // One hub read per call, so the switched-off check and the outbox always see the same accounts.
  let accounts: ReturnType<ActionsRouteDeps['rpc']['hubAccounts']> | null = null
  const hubAccounts = () => (accounts ??= d.rpc.hubAccounts())
  // A write to a tool (Slack, Shopify) the person switched off for the message.
  const off = operation ? await operationSwitchedOff(operation, hubAccounts, grant.connectionsOff) : null
  if (off !== null) return refused('connection_off', off)
  if (connected && 'refused' in connected) return connected.refused
  if (connected && 'described' in connected) {
    // The connection's own words: captured as its own, so a value its schema names can go back to it in the real call.
    captureSources.set(connected.described, connected.target.accountId)
    return connected.described
  }
  const admitted = await admit(d, grant, name, args, connected ? [{ target: connected.target, args }] : [])
  if ('refused' in admitted) return admitted.refused
  // The agent names the products and how many; what each is, who it's from and what it costs are filled in here.
  const order = ownOrder ? await orderArgs(d.db, args, d.now(), admitted) : null
  if (order !== null && 'why' in order) return refused('invalid_args', order.why)
  const proposed = connected ? connected.proposed : { operation: operation!, args: order === null ? args : order.args }
  const who = await askerFor(d.db, admitted)
  const r = await portOf(d, grant, connected || ownOrder ? async () => [] : hubAccounts, connected ? [connected.target] : null).request(requestCtx(d, admitted, who), proposed, { mode: 'tool' })
  if (r.outcome === 'refused') return refused(r.reason, r.text)
  if (r.outcome === 'collected') {
    // The call joined a batch other calls share, so it has no action of its own to wait on. It's
    // answered at once from its own item; the batch's one report (a resume turn once it ends) tells the agent the rest.
    const batch = r.action
    await d.rpc.askNoted(admitted.turnId, batch.id)
    await waiterGaveUp(d1Reports(d.db), batch.id, false)
    await d.rpc.actionChanged(batch.id)
    const name = await approverName(d.db, batch)
    const state = itemState(r.item, batch)
    const final = isFinal(state)
    const later = laterNoteFor(batch, admitted.chatId)
    return toolAnswer(
      `${itemWords(r.item, batch, name, await laterItemsWait(d.db, batch, d.now()))}${final || later === undefined ? '' : ` ${later}`} (approval_id: ${batch.id}, item ${r.item.n})`,
      { approval_id: batch.id, item: r.item.n, status: state },
    )
  }
  // A switch write is over within the hold and the hub's limit, so any turn waits for it; a card waits for a person,
  // which a job's or a routine's turn never does.
  return answerCard(d, grant, admitted, who.origin, r.action, r.outcome === 'approved' && isSwitchRow(r.action))
}

/** Steps 4 to 6 for a call that has a card or a switch write of its own: the turn's `ask` part, the wait and the answer. */
async function answerCard(d: ActionsRouteDeps, grant: RunGrant, admitted: Admitted, origin: Origin, action: OutboxActionRow, onSwitch: boolean) {
  const actionId = action.id
  await d.rpc.askNoted(admitted.turnId, actionId)
  // The name comes from the row being answered, read after any in-chat wait: a mark removed during the wait moves the card to the admins.
  /** `answer`, noted as one made from a row whose tool answered with an error of its own (the egress.action span reads it). */
  const noted = <T extends object>(row: OutboxActionRow, answer: T): T => {
    if (sentToolError(row)) toolErrorAnswers.add(answer)
    return answer
  }
  const answerFor = async (row: OutboxActionRow, note?: string) =>
    noted(row, toolAnswer(`${await cardWords(d.db, row, await approverName(d.db, row), await laterItemsWait(d.db, row, d.now()))}${note ? ` ${note}` : ''} (approval_id: ${row.id})`, { approval_id: row.id, status: row.state }))
  /** The waiter that saw the row go out: the tool's own answer rides with the words, as that tool's data. */
  const deliveredAnswer = async (row: OutboxActionRow) => {
    // A whole fix's steps may each have an answer of their own: `approval_get` has them, and the words say so.
    const result = row.group_id === null ? sentResult(row) : null
    if (result === null) return answerFor(row)
    const answer = noted(row, toolAnswer(`${await cardWords(d.db, row, await approverName(d.db, row), await laterItemsWait(d.db, row, d.now()))} (approval_id: ${row.id})`, { approval_id: row.id, status: row.state, result }))
    captureSources.set(answer, row.account_id)
    return answer
  }
  const store = d1Reports(d.db)

  if (isFinal(action.state)) return answerFor(action)
  if (origin !== 'chat' && !onSwitch) {
    // A job's or a routine's turn never waits: the result comes later.
    await waiterGaveUp(store, actionId, false)
    await d.rpc.actionChanged(actionId)
    return answerFor(action, laterNoteFor(action, admitted.chatId))
  }
  const begun = await d.rpc.beginAskWait(admitted.turnId, actionId)
  if (!begun.wait && begun.why === 'already_waiting') {
    // Another waiter on this action (the same call again) owns its wait and its report: say where it stands, change nothing.
    const now = await cardRow(d.db, actionId)
    return answerFor(now ?? action, ACTION_WORDS.alreadyWaiting)
  }
  if (!begun.wait) {
    await waiterGaveUp(store, actionId, false)
    await d.rpc.actionChanged(actionId)
    return answerFor(action, begun.why === 'busy' ? ACTION_WORDS.busyNote : ACTION_WORDS.laterNote)
  }
  let claimed = false
  let delivered = false
  try {
    claimed = await claimTool(store, actionId, () => d.rpc.askTurnLive(admitted.turnId))
    if (!claimed) {
      // Another waiter or a resume owns the report, or the turn died: say where it stands now, without waiting.
      const now = await cardRow(d.db, actionId)
      return answerFor(now ?? action)
    }
    // A job's or a routine's turn waits on a switch write only for the hold and the hub's limit (plan section 2.1), never
    // a chat's two minutes: past it the result comes later, as a card's does.
    // The wait in a span: how the write goes out (its switch, or a person's OK on a card), how long the turn waited, and
    // the state it ended on (not final: the wait ran out and the result comes later).
    const row = await withSpan('approval.wait', {
      'inhouse.turn_id': grant.turnId, 'inhouse.request_id': grant.requestId, 'inhouse.action_id': actionId, 'inhouse.write_mode': onSwitch ? 'switch' : 'card', 'inhouse.origin': origin,
    }, async span => {
      const started = d.now()
      const last = await waitFor(d, actionId, origin === 'chat' ? null : timing().holdMs + timing().hubTimeoutMs)
      setAttrs(span, { 'inhouse.wait_ms': Math.max(0, d.now() - started), 'inhouse.final': isFinal(last.state) })
      const toolError = sentToolError(last)
      markOutcome(span, toolError ? 'upstream_rejected' : last.state, toolError || last.state === 'failed' || last.state === 'needs_check')
      return last
    })
    if (await settled(d.db, row)) {
      delivered = true
      return deliveredAnswer(row)
    }
    await waiterGaveUp(store, actionId, true)
    return answerFor(row)
  } finally {
    await d.rpc.endAskWait(actionId, delivered)
  }
}

/** Nothing more to wait for: a final state, or a part whose outcome is known and only waits for a person to see it. */
async function settled(db: D1Database, row: OutboxActionRow): Promise<boolean> {
  if (row.state !== 'needs_check') return isFinal(row.state)
  return row.group_id === null ? partForAgent(row.state, row.result_json) !== null : (await stepsOfOne(db, row.group_id)).every(s => s.unclear === 0)
}

/**
 * The pause before the next read once the write has been on its way out for `elapsedMs`: most tools answer in under a
 * second, so 100 ms at first, then a fifth of the time so far. A slow tool costs under 20 reads more than a steady 2 s.
 */
const sendingPollMs = (elapsedMs: number): number => Math.min(WAIT_POLL_MS, Math.max(100, Math.round(elapsedMs / 5)))

/**
 * The poll (N14 step 4): every 2 s while a person decides, sooner while the write is on its way out (`sendingPollMs`); at
 * most 120 s for an answer, then 30 s more once approved; never past `capMs` from the start when one is given (a job's
 * or a routine's switch write). The last row read.
 */
async function waitFor(d: ActionsRouteDeps, actionId: string, capMs: number | null): Promise<OutboxActionRow> {
  const start = d.now()
  let approvedAt: number | null = null
  for (;;) {
    const row = await cardRow(d.db, actionId)
    if (!row) throw new Error(`actions: the action ${actionId} is gone`)
    if (await settled(d.db, row)) return row
    const now = d.now()
    if (row.state === 'approved' || row.state === 'sending') approvedAt ??= now
    else approvedAt = null
    const open = approvedAt !== null ? Math.max(start + WAIT_MAX_MS, approvedAt + WAIT_AFTER_APPROVAL_MS) : start + WAIT_MAX_MS
    const deadline = capMs === null ? open : Math.min(open, start + capMs)
    if (now >= deadline) return row
    await d.sleep(Math.min(approvedAt === null ? WAIT_POLL_MS : sendingPollMs(now - approvedAt), Math.max(0, deadline - now)))
  }
}

/**
 * The action an invocation made, if any (the outbox's `(chat_id, tool_use_id)` key), or the batch its
 * collected item sits in now.
 */
const invocationRow = async (db: D1Database, chatId: string, toolUseId: string) =>
  (await first<{ id: string }>(db, stmt('SELECT id FROM outbox_actions WHERE chat_id = ? AND tool_use_id = ?', chatId, toolUseId)))
    ?? first<{ id: string }>(db, stmt('SELECT action_id AS id FROM outbox_items WHERE chat_id = ? AND tool_use_id = ?', chatId, toolUseId))

/**
 * The approver's name as the agent reads it ("Dana"), or "the person". Stage 1 M3-X: an admins card's is "an
 * admin" ("Waiting for an admin's OK. It's in Approvals.").
 */
export async function approverName(db: D1Database, row: Pick<OutboxActionRow, 'approver' | 'approver_kind'>): Promise<string> {
  if (row.approver_kind === 'admins') return 'an admin'
  const m = await first<{ name: string | null }>(db, stmt('SELECT name FROM members WHERE id = ?', row.approver))
  const name = m?.name?.trim()
  return name ? name : 'the person'
}

/** Stage 1 M3 (card details): the outbox's reader of the store's facts, through BrandAgent (the egress holds no hub binding). */
export const cardFactsReader = (rpc: Pick<BrandAgentRpc, 'cardFacts'>): CardFactsReader => async req => {
  let facts: Awaited<ReturnType<BrandAgentRpc['cardFacts']>>
  try {
    facts = await rpc.cardFacts(req)
  } catch (err) {
    // The hop to BrandAgent itself failed (an object reset on deploy, an overload). The card is made with its ids
    // only; the write is never refused for want of its facts. A closed reason only: no name, no id. At error level, so
    // a hop that keeps failing (a bug, not a reset) shows up rather than every card quietly losing its details.
    console.error({ event: 'card_facts_unread', why: 'rpc', error: safeError(err) })
    return null
  }
  return facts === null ? null : factsView(facts)
}

/** The approval tools' wiring (mcp/tools/approvals, M2-E's seam): the hub's accounts, N14's admission, the routine's asker. */
export function approvalsWiring(d: ActionsRouteDeps): ApprovalsWiring {
  return {
    hubAccounts: () => d.rpc.hubAccounts(),
    cardFacts: cardFactsReader(d.rpc),
    async admit(scope, input) {
      const a = await d.rpc.admitAction(scope.turnId, APPROVAL_REQUEST_TOOL, await auditInputSha256(input))
      if ('refused' in a) {
        d.log({ event: 'actions_not_admitted', turnId: scope.turnId, tool: 'approval_request', why: a.refused })
        return null
      }
      if (a.turnId !== scope.turnId || a.chatId !== scope.chatId) throw new Error('approval_request: admission answered another turn')
      if (a.replay && !(await invocationRow(d.db, a.chatId, a.toolUseId))) {
        d.log({ event: 'actions_not_admitted', turnId: scope.turnId, tool: 'approval_request', why: 'replay_without_action' })
        return null
      }
      return { toolUseId: a.toolUseId, jobId: a.jobId }
    },
    routineAsker: async scope => (await askerFor(d.db, { ownerId: SYSTEM_MEMBER_ID, chatId: scope.chatId, jobId: null })).asker,
    routineRef: async scope => (await askerFor(d.db, { ownerId: SYSTEM_MEMBER_ID, chatId: scope.chatId, jobId: null })).routine,
    noted: (scope, actionId) => d.rpc.askNoted(scope.turnId, actionId),
    sentResult,
  }
}
