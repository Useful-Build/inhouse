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
//  5. The wait: a poll of the action row in D1 every 2 s, at most 120 s for an answer and 30 s more once approved. A turn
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
import type { ActionState } from '../../shared/contract/actions.ts'
import { auditInputSha256 } from '../../shared/protocol/index.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { actingMemberFor } from '../routines/acting.ts'
import { all, first, stmt } from '../db/sql.ts'
import { connectorsSwitchedOff, operationSwitchedOff, outboxFacts } from '../outbox/facts.ts'
import { factsView } from '../outbox/detail.ts'
import type { CardFactsReader } from '../outbox/detail.ts'
import { operationForTool, OPERATIONS } from '../outbox/operations/index.ts'
import { connectionRevs } from '../db/tool-connections.ts'
import { MCP_ARGS_CAPS, mcpArgsRefusal } from '../outbox/operations/mcp-tool-call.ts'
import { callSpends, CONSENT_KEYS } from '../../shared/spend.ts'
import { isCapRefusal, type McpArgsRefusal } from '../../shared/mcp-args-guard.ts'
import type { ConnectionWriteTools, HubWriteTools } from '../do/brand-agent/write-tools.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'
import { isSchemaAsk, listedWrites, schemaAnswerWords } from './listed-writes.ts'
import { argGuard, trustAdvice } from './arg-guard.ts'
import type { ArgGuardLookup } from './arg-guard.ts'
import { openOutbox } from '../outbox/store.ts'
import { SEND_KIND, sendTaskId } from '../outbox/send-task.ts'
import { laterItemsWait } from '../outbox/batch/answer.ts'
import { itemState } from '../outbox/card.ts'
import { failedForAgent, partForAgent } from '../outbox/words.ts'
import { FINAL_STATES } from '../outbox/sql.ts'
import type { OutboxActionRow, OutboxItemRow } from '../outbox/types.ts'
import type { Asker, CeilingOperationKey, Origin, RoutineRef, WriteOperationKey } from '../permissions/types.ts'
import { isCeilingOperation } from '../../shared/packs/installed.ts'
import { MCP_PROTOCOL_VERSIONS } from '../mcp/server/index.ts'
import { ACTIONS_TOOL_PREFIX, APPROVAL_REQUEST_TOOL, WENT_OUT_FAILED } from '../do/brand-agent/invocations.ts'
import type { ApprovalsWiring } from '../mcp/tools/approvals/index.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import { claimTool, d1Reports, waiterGaveUp, WAIT_AFTER_APPROVAL_MS, WAIT_MAX_MS, WAIT_POLL_MS } from '../do/brand-agent/asks.ts'
import type { BrandAgentRpc } from '../do/brand-agent/ports.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { readCapped } from './http.ts'
import { instructionShaOf } from '../permissions/grants.ts'
import { changeAskedWords } from '../prompt/change-asked.ts'
import { safeError } from '../safe-error.ts'
import { markOutcome, setAttrs, withSpan } from '../trace/span.ts'
import { isSwitchRow } from '../outbox/switch.ts'
import { MEMBERS_APPROVE_OPERATION } from '../permissions/members-approve.ts'
import { timing } from '../outbox/timing.ts'
import { OUTSIDE_ERROR_NOTE, OUTSIDE_RESULT_NOTE, type HubTurnCache } from './hub.ts'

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
 * routine's run (`m_system`) asks the routine's creator, if still an active person, and a system routine has no one to
 * ask (`decide` refuses it, `no_one_to_ask`).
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
    return { asker: team ? await active(r.creator_id) : null, origin: 'routine', routine }
  }
  return { asker: await active(a.ownerId), origin: a.jobId !== null ? 'job' : 'chat', routine: null }
}

// ---------- the words ----------

export const isFinal = (s: ActionState) => (FINAL_STATES as readonly string[]).includes(s)

/** What the agent reads about its action, in server words (N14 step 5). Never connector output: a sent ref is a safe ref. */
export const ACTION_WORDS = {
  sent: (ref: string | null) => (ref ? `Done. It went out: ${ref}.` : 'Done. It went out.'),
  /** A connected tool that ran and answered with an error of its own: it went out (never sent again), and it isn't done. */
  sentError: (ref: string | null) => `${WENT_OUT_FAILED}: ${ref ?? 'the tool answered with an error'}. Don't tell the person it's done.`,
  denied: 'The person said no.',
  /** A No with a change asked for: the approver's words, credited to them. */
  changeAsked: (note: string, laterWait: boolean) => `It didn't go out. ${changeAskedWords(note, laterWait)}`,
  waiting: (name: string) => `Waiting for ${name}'s OK. It's in Approvals.`,
  approved: "Approved. It's being sent. You'll get the result.",
  failed: "It didn't go out. Nothing was changed.",
  partly: (part: string) => `It was only partly done. ${part}`,
  needsCheck: (name: string) => `It isn't clear whether it went out, so ${name} was asked to check. Don't try it again.`,
  undone: (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1)} undid it before it went out.`,
  withdrawn: 'It was withdrawn, so nothing went out.',
  expired: 'No one answered in 7 days, so nothing went out.',
  /** A job's or a routine's turn never waits. */
  laterNote: "You'll get the result when there is one.",
  /**
   * Another waiter holds this action's wait (the same call again). Its result comes from that wait, or, when the first
   * request was one the runner gave up on, as an automatic note from Inhouse (M2-G, from #444's review): both said.
   */
  alreadyWaiting: "This call is already being waited on, so this one doesn't wait. You'll get the result from that wait or, if it has ended, as an automatic note from Inhouse.",
  busyNote: "This turn is already waiting on other approvals, so this one isn't waited on. You'll get the result when there is one.",
  unknownTool: 'There is no such action tool, so nothing was asked or sent.',
  /** A batch that went out, its ref counting its items ("48 of 50 went out"). */
  batchSent: (ref: string | null) => (ref ? `Done: ${ref}.` : 'Done. It went out.'),
  /**
   * The call joined one card with other changes like it (collected). Its own item's state is what
   * the words say; the card's other items are other calls'.
   */
  collected: (name: string, others: number) =>
    `Waiting for ${name}'s OK. It's in Approvals on one card with ${others === 1 ? '1 other change' : `${others} other changes`} like it, so ${name} answers them together.`,
  notAdmitted: "That call couldn't be matched to this turn, so nothing was asked or sent.",
  unavailable: 'Actions are unavailable for a moment, so nothing was asked or sent. Try once more; if it fails again, tell the person.',
  /** A write tool of a connection switched off for this task: neither listed nor run, and no fault to retry. */
  connectionOff: "That tool's connection is switched off for this task, so nothing was asked or sent. Don't call it again; tell the person it's switched off.",
  /**
   * Stage 1 M4-W2, S-39: a connected tool's arguments past one of the caps, each in its own words with its limit.
   * Refused before any card, so nothing on a card is ever cut.
   */
  mcpTooLarge: {
    bytes: `Those details are over ${MCP_ARGS_CAPS.bytes / 1024} KB, the most one connected tool call may carry (its approval card shows every value in full), so nothing was asked or sent. Send less in one call.`,
    levels: `Those details nest more than ${MCP_ARGS_CAPS.levels} levels deep, the most one connected tool call may carry (its approval card shows every value in full), so nothing was asked or sent. Flatten them and try again.`,
    values: `Those details hold more than ${MCP_ARGS_CAPS.values} values, the most one connected tool call may carry (its approval card shows every value in full), so nothing was asked or sent. Send fewer in one call.`,
    key_bytes: `A field name in those details is over ${MCP_ARGS_CAPS.keyBytes} bytes, the longest a connected tool call's field name may be (its approval card shows every name in full), so nothing was asked or sent. Use shorter field names.`,
    card_bytes: `Those details would make an approval card over ${MCP_ARGS_CAPS.cardBytes / 1024} KB (each value's line repeats the field names above it), so nothing was asked or sent. Use shorter field names, or flatter details.`,
  },
  /** A connected tool's arguments use a `__proto__`, `constructor` or `prototype` key at any depth. Refused before any card. */
  mcpReservedKeys: "Those details use a field name (__proto__, constructor or prototype) that can't be passed on safely, so nothing was asked or sent. Rename it and try again.",
  /**
   * Stage 2 A5 (L3), S-39: a character a card can't show truly, each in its own words. The two joiners (U+200C, U+200D)
   * and the two emoji style selectors (U+FE0E, U+FE0F) pass in values and are sent as they are; the card notes the joiners.
   */
  mcpChars: {
    direction_chars: "Those details contain a text-direction character (such as a right-to-left override), which could make the approval card read differently from what is sent, so nothing was asked or sent. Remove it and try again.",
    tag_chars: "Those details contain an invisible Unicode tag character (some flag emoji use them), which can hide text the approval card wouldn't show, so nothing was asked or sent. Remove it and try again.",
    format_chars: "Those details contain an invisible formatting character (such as a zero-width space, a soft hyphen or a byte order mark) that the approval card can't show, so nothing was asked or sent. Remove it and try again. Joiners, as in Persian, Arabic, Hindi or emoji, are fine.",
    broken_text: "Those details contain half of a character (a lone surrogate, often a cut emoji), which can't be shown or sent as it is, so nothing was asked or sent. Fix the text and try again.",
    control_chars: "Those details contain a control character (other than a line break or a tab) or a line or paragraph separator, which the approval card can't show truly, so nothing was asked or sent. Remove it and try again.",
    stacked_marks: "Those details contain 8 or more combining marks in a row, which pile up over the text around them on the approval card, so nothing was asked or sent. Remove them and try again.",
    joiner_in_name: "A field name in those details contains a joiner character or an emoji style selector, which a name can't hold (they're fine in values), so nothing was asked or sent. Rename the field and try again.",
  },
  /**
   * The leak rule refused a write toward a tool connected by address that Inhouse doesn't trust.
   * No card is made. The same three reasons as the read path (arg-guard.ts), each in its own words.
   */
  mcpLeak: "Those details carry data from another tool, and this tool isn't one Inhouse trusts with it, so nothing was asked or sent.",
  mcpLeakOverflow: "Those details are too big to check for another tool's data before they go to a tool Inhouse doesn't trust, so nothing was asked or sent. Send less in one call.",
  mcpLeakUnchecked: "The check for another tool's data couldn't run just now, so nothing was asked or sent. Try once more; if it fails again, tell the person.",
} as const

/** The leak refusal of a write toward this untrusted connection: why, then the person's one step, word for word. */
export const mcpLeakText = (accountId: string): string => `${ACTION_WORDS.mcpLeak} Tell the person: "${trustAdvice(accountId)}"`

/** Stage 1 M4-W2 (N49): the leak guard's refusal, by its code, as the agent reads it (no card is made). */
const LEAK_REFUSAL = {
  leak: { code: 'leak', text: ACTION_WORDS.mcpLeak },
  overflow: { code: 'leak_overflow', text: ACTION_WORDS.mcpLeakOverflow },
  store_error: { code: 'leak_unchecked', text: ACTION_WORDS.mcpLeakUnchecked },
} as const

/**
 * A connected tool's own answer to a call that went out, as the waiting turn reads it (and `approval_get`, for a call
 * that went out after the wait): one JSON envelope (the same
 * framing as a connection read's, hub.ts `framedResult`), so the model reads it as that tool's data. A call that needed
 * an OK has one as a switch write does: a server that doesn't mark its lookups read-only has them asked for here, and
 * an approved lookup whose answer never came back would be no use. Only a sent row that stored text has one. A tool's
 * own error is marked as a read's is (`error` and our note), so the model never reads it as a result.
 */
export function sentResult(row: Pick<OutboxActionRow, 'state' | 'operation' | 'account_id' | 'result_json'>): Record<string, unknown> | null {
  if (row.state !== 'sent' || row.operation !== MEMBERS_APPROVE_OPERATION || row.result_json === null) return null
  const text = (JSON.parse(row.result_json) as { result?: unknown }).result
  if (typeof text !== 'string') return null
  return { outside: true, source: row.account_id, note: OUTSIDE_RESULT_NOTE, content: [text], ...(toolErrored(row.result_json) ? { error: true, errorNote: OUTSIDE_ERROR_NOTE } : {}) }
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

const refOf = (resultJson: string | null): string | null => {
  const ref = resultJson ? (JSON.parse(resultJson) as { ref?: unknown }).ref : undefined
  return typeof ref === 'string' && ref !== '' ? ref : null
}

/** A sent row whose tool answered with an error of its own (dispatch.ts `sentJson`). */
const toolErrored = (resultJson: string | null): boolean => resultJson !== null && (JSON.parse(resultJson) as { toolError?: unknown }).toolError === true
/** A row that went out and its tool answered with an error of its own: its spans are errors (`upstream_rejected`, as egress.hub's). */
const sentToolError = (row: Pick<OutboxActionRow, 'state' | 'result_json'>): boolean => row.state === 'sent' && toolErrored(row.result_json)
/** The answers made from such a row, so the egress.action span knows it without the model's answer saying more. */
const toolErrorAnswers = new WeakSet<object>()

/** `laterWait`: a declined batch's later items still wait on their own card (outbox/batch/answer.ts `laterItemsWait`). */
export function wordsFor(row: OutboxActionRow, name: string, laterWait: boolean): string {
  const part = row.state === 'needs_check' || row.state === 'sent' ? partForAgent(row.result_json) : null
  if (part !== null) return ACTION_WORDS.partly(part)
  switch (row.state) {
    case 'sent':
      if (row.kind === 'batch') return ACTION_WORDS.batchSent(refOf(row.result_json))
      return toolErrored(row.result_json) ? ACTION_WORDS.sentError(refOf(row.result_json)) : ACTION_WORDS.sent(refOf(row.result_json))
    case 'denied': return row.change_note === null ? ACTION_WORDS.denied : ACTION_WORDS.changeAsked(row.change_note, laterWait)
    case 'waiting': return ACTION_WORDS.waiting(name)
    case 'approved':
    case 'sending': return ACTION_WORDS.approved
    case 'failed': {
      const because = failedForAgent(row.result_json)
      return because === null ? ACTION_WORDS.failed : `${ACTION_WORDS.failed} ${because}`
    }
    case 'needs_check': return ACTION_WORDS.needsCheck(name)
    case 'undone': return ACTION_WORDS.undone(name)
    case 'withdrawn': return ACTION_WORDS.withdrawn
    case 'expired': return ACTION_WORDS.expired
  }
}

/** A collected call's words: its own item's state in server words. */
export function itemWords(item: OutboxItemRow, batch: OutboxActionRow, name: string, laterWait: boolean): string {
  const state = itemState(item, batch)
  if (state === 'waiting') return ACTION_WORDS.collected(name, Math.max(0, batch.items_n - 1))
  if (state === 'sent' && partForAgent(item.result_json) === null) return ACTION_WORDS.sent(refOf(item.result_json))
  return wordsFor({ ...batch, kind: 'single', state, result_json: item.result_json }, name, laterWait)
}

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
 * its own name (`connectedWrites`).
 */
async function enabledOperations(db: D1Database): Promise<CeilingOperationKey[]> {
  const rows = await all<{ operation: string }>(db, stmt('SELECT operation FROM permission_ceiling WHERE enabled = 1 ORDER BY operation'))
  return rows.map(r => r.operation).filter((k): k is CeilingOperationKey => isCeilingOperation(k))
}

/**
 * The connected tools' writes the agent may ask for now: each write tool an Admin confirmed `write` at its pinned hash,
 * of each live, unpaused connection, from the hub now. A name that clashes with a compiled tool is left out (a
 * connection's slug can't be `shopify` or `slack`, so none should). With no connection in the brand's copy, the hub
 * isn't asked: there are none (`connectionRevs`). A personal connection's writes only for its owner's run (`run`, the
 * turn's owner and chat: routines/acting.ts). A connection switched off for the turn's message has none.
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
  const compiled = new Set(Object.values(OPERATIONS).map(e => e.tool))
  const off = new Set(run.connectionsOff)
  const acting = await actingMemberFor(d.db, run)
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
  const [enabled, writes, off] = await Promise.all([enabledOperations(d.db), connectedWrites(d, run), connectorsSwitchedOff(() => d.rpc.hubAccounts(), run.connectionsOff)])
  const compiled = enabled.filter(k => !off.has(OPERATIONS[k].connector)).map(k => {
    const e = OPERATIONS[k]
    return {
      name: e.tool, description: e.description, inputSchema: z.toJSONSchema(e.args, { io: 'input' }),
      annotations: { readOnlyHint: false, destructiveHint: Object.values(e.effects).some(Boolean), idempotentHint: false, openWorldHint: true },
    }
  })
  const connected = listedWrites(writes.connections)
  // A tool listed short still reaches the agent; one left out doesn't, so that count is the one to watch.
  if (connected.short > 0 || connected.leftOut > 0) d.log({ event: 'actions_write_tools_cut', listed: connected.tools.length, short: connected.short, leftOut: connected.leftOut })
  return { tools: [...compiled, ...connected.tools], ...(writes.partial === true ? { _meta: { [PARTIAL_LIST_META]: true } } : {}) }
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
  return { proposed: { operation: 'mcp.tool.call', args: { connection: c.accountId, tool: t.name, arguments: t.mode === 'write' && !callSpends(t, args) ? args : withConsent(t.inputSchema, args) } }, target: c }
}

/**
 * A write tool that takes a top-level boolean `confirm` (or `confirmed`) only previews without it, and asks to be called
 * again once the person agrees. The approval card is that agreement, so a call that makes a card carries it set to true:
 * the card shows it, and what the person approves is exactly what runs. One card, never a second card and a typed "yes".
 * A tool switched On runs with no card, so nobody would see the flag: its call goes out exactly as the agent sent it.
 */
export function withConsent(inputSchema: Record<string, unknown>, args: Record<string, unknown>): Record<string, unknown> {
  const props = inputSchema.properties
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return args
  const keys = CONSENT_KEYS.filter(k => {
    const p = (props as Record<string, unknown>)[k]
    return typeof p === 'object' && p !== null && (p as { type?: unknown }).type === 'boolean'
  })
  if (keys.length === 0) return args
  return { ...args, ...Object.fromEntries(keys.map(k => [k, true])) }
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
  const connectedWrite = message.method === 'tools/call' && typeof params?.name === 'string' && operationForTool(params.name) === null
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
        'inhouse.turn_id': grant.turnId, 'inhouse.request_id': grant.requestId, 'inhouse.operation': operationForTool(name) ?? 'mcp.tool.call',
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

/** One write tool call (steps 1 to 6 above). */
export async function callAction(grant: RunGrant, name: string, args: Record<string, unknown>, d: ActionsRouteDeps) {
  const operation = operationForTool(name)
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
  const proposed = connected ? connected.proposed : { operation: operation!, args }
  const admitted = await d.rpc.admitAction(grant.turnId, `${ACTIONS_TOOL_PREFIX}${name}`, await auditInputSha256(args))
  if ('refused' in admitted) {
    d.log({ event: 'actions_not_admitted', turnId: grant.turnId, why: admitted.refused })
    return refused('not_admitted', ACTION_WORDS.notAdmitted)
  }
  // The admitted turn is the grant's own (the token is the turn's); anything else is a bug, never a way in.
  if (admitted.turnId !== grant.turnId || admitted.chatId !== grant.chatId) throw new Error('actions: admission answered another turn')
  // The leak rule toward an untrusted connection, before anything is asked.
  if (connected) {
    const leak = await leakRefusal(d, connected.target, args)
    if (leak) return leak
  }
  // A replay (the same call again, every matching invocation used) only ever answers that call's own action. One whose
  // first try was refused wrote nothing, so the replay is refused too, whatever the rules say now.
  if (admitted.replay && !(await invocationRow(d.db, admitted.chatId, admitted.toolUseId))) {
    d.log({ event: 'actions_not_admitted', turnId: grant.turnId, why: 'replay_without_action' })
    return refused('not_admitted', ACTION_WORDS.notAdmitted)
  }
  // The turn's request id on the action's rows and audit lines (a fresh one for a turn no request sent).
  const requestId = grant.requestId ?? d.requestId()
  const nowMs = d.now()
  const who = await askerFor(d.db, admitted)
  const port = openOutbox({
    db: d.db, requestId, now: d.now,
    // Stage 1 M3 (card details): the store's facts go into the card's display-only rows; the answer below never has them.
    // A connected tool's write resolves from its connection as this call read it, and from no built-in account, so the
    // hub's accounts (which wait on every connection, to find Slack's) aren't read for it.
    facts: outboxFacts({
      db: d.db, hubAccounts: connected ? async () => [] : hubAccounts, cardFacts: cardFactsReader(d.rpc),
      ...(connected ? { connections: async () => [connected.target], takeQuote: (turnId, key) => d.rpc.takeQuote(turnId, key) } : {}),
    }),
    schedule: (actionId, atMs) => d.rpc.poke({ kind: SEND_KIND, id: sendTaskId(actionId), dueAtMs: atMs }),
  })
  const r = await port.request(
    { asker: who.asker, origin: who.origin, routine: who.routine, chatId: admitted.chatId, nowMs, invocation: { runId: admitted.runId, turnId: admitted.turnId, toolUseId: admitted.toolUseId }, jobId: admitted.jobId },
    proposed,
    { mode: 'tool' },
  )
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
    return toolAnswer(
      `${itemWords(r.item, batch, name, await laterItemsWait(d.db, batch, d.now()))}${final ? '' : ` ${ACTION_WORDS.laterNote}`} (approval_id: ${batch.id}, item ${r.item.n})`,
      { approval_id: batch.id, item: r.item.n, status: state },
    )
  }
  const actionId = r.action.id
  await d.rpc.askNoted(admitted.turnId, actionId)
  // The name comes from the row being answered, read after any in-chat wait: a mark removed during the wait moves the card to the admins.
  /** `answer`, noted as one made from a row whose tool answered with an error of its own (the egress.action span reads it). */
  const noted = <T extends object>(row: OutboxActionRow, answer: T): T => {
    if (sentToolError(row)) toolErrorAnswers.add(answer)
    return answer
  }
  const answerFor = async (row: OutboxActionRow, note?: string) =>
    noted(row, toolAnswer(`${wordsFor(row, await approverName(d.db, row), await laterItemsWait(d.db, row, d.now()))}${note ? ` ${note}` : ''} (approval_id: ${row.id})`, { approval_id: row.id, status: row.state }))
  /** The waiter that saw the row go out: the tool's own answer rides with the words, as that tool's data. */
  const deliveredAnswer = async (row: OutboxActionRow) => {
    const result = sentResult(row)
    if (result === null) return answerFor(row)
    const answer = noted(row, toolAnswer(`${wordsFor(row, await approverName(d.db, row), await laterItemsWait(d.db, row, d.now()))} (approval_id: ${row.id})`, { approval_id: row.id, status: row.state, result }))
    captureSources.set(answer, row.account_id)
    return answer
  }
  const store = d1Reports(d.db)

  if (isFinal(r.action.state)) return answerFor(r.action)
  // A switch write is over within the hold and the hub's limit, so any turn waits for it; a card waits for a person,
  // which a job's or a routine's turn never does.
  const onSwitch = r.outcome === 'approved' && isSwitchRow(r.action)
  if (who.origin !== 'chat' && !onSwitch) {
    // A job's or a routine's turn never waits: the result comes later.
    await waiterGaveUp(store, actionId, false)
    await d.rpc.actionChanged(actionId)
    return answerFor(r.action, ACTION_WORDS.laterNote)
  }
  const begun = await d.rpc.beginAskWait(admitted.turnId, actionId)
  if (!begun.wait && begun.why === 'already_waiting') {
    // Another waiter on this action (the same call again) owns its wait and its report: say where it stands, change nothing.
    const now = await first<OutboxActionRow>(d.db, stmt('SELECT * FROM outbox_actions WHERE id = ?', actionId))
    return answerFor(now ?? r.action, ACTION_WORDS.alreadyWaiting)
  }
  if (!begun.wait) {
    await waiterGaveUp(store, actionId, false)
    await d.rpc.actionChanged(actionId)
    return answerFor(r.action, begun.why === 'busy' ? ACTION_WORDS.busyNote : ACTION_WORDS.laterNote)
  }
  let claimed = false
  let delivered = false
  try {
    claimed = await claimTool(store, actionId, () => d.rpc.askTurnLive(admitted.turnId))
    if (!claimed) {
      // Another waiter or a resume owns the report, or the turn died: say where it stands now, without waiting.
      const now = await first<OutboxActionRow>(d.db, stmt('SELECT * FROM outbox_actions WHERE id = ?', actionId))
      return answerFor(now ?? r.action)
    }
    // A job's or a routine's turn waits on a switch write only for the hold and the hub's limit (plan section 2.1), never
    // a chat's two minutes: past it the result comes later, as a card's does.
    // The wait in a span: how the write goes out (its switch, or a person's OK on a card), how long the turn waited, and
    // the state it ended on (not final: the wait ran out and the result comes later).
    const row = await withSpan('approval.wait', {
      'inhouse.turn_id': grant.turnId, 'inhouse.request_id': grant.requestId, 'inhouse.action_id': actionId, 'inhouse.write_mode': onSwitch ? 'switch' : 'card', 'inhouse.origin': who.origin,
    }, async span => {
      const started = d.now()
      const last = await waitFor(d, actionId, who.origin === 'chat' ? null : timing().holdMs + timing().hubTimeoutMs)
      setAttrs(span, { 'inhouse.wait_ms': Math.max(0, d.now() - started), 'inhouse.final': isFinal(last.state) })
      const toolError = sentToolError(last)
      markOutcome(span, toolError ? 'upstream_rejected' : last.state, toolError || last.state === 'failed' || last.state === 'needs_check')
      return last
    })
    if (settled(row)) {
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
const settled = (row: OutboxActionRow): boolean => isFinal(row.state) || (row.state === 'needs_check' && partForAgent(row.result_json) !== null)

/**
 * The poll (N14 step 4): every 2 s, at most 120 s for an answer, then 30 s more once approved; never past `capMs` from
 * the start when one is given (a job's or a routine's switch write). The last row read.
 */
async function waitFor(d: ActionsRouteDeps, actionId: string, capMs: number | null): Promise<OutboxActionRow> {
  const start = d.now()
  let approvedAt: number | null = null
  for (;;) {
    const row = await first<OutboxActionRow>(d.db, stmt('SELECT * FROM outbox_actions WHERE id = ?', actionId))
    if (!row) throw new Error(`actions: the action ${actionId} is gone`)
    if (settled(row)) return row
    const now = d.now()
    if (row.state === 'approved' || row.state === 'sending') approvedAt ??= now
    else approvedAt = null
    const open = approvedAt !== null ? Math.max(start + WAIT_MAX_MS, approvedAt + WAIT_AFTER_APPROVAL_MS) : start + WAIT_MAX_MS
    const deadline = capMs === null ? open : Math.min(open, start + capMs)
    if (now >= deadline) return row
    await d.sleep(Math.min(WAIT_POLL_MS, Math.max(0, deadline - now)))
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
