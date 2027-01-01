// The model route (p3-design 8.2 and 8.3): the spend gate's egress side. `POST /model/v1/messages` is checked, priced at
// its worst case, admitted by the BrandAgent, confirmed with one renew, sent upstream once, leased (renewed every 20 s
// with its running usage) and closed exactly once from a `finally` that also runs when the caller goes away.
// `POST /model/v1/messages/count_tokens` (the CLI's own counts) passes unpriced, at most 50 per turn.
import { webSearchOn } from '../../shared/contract/settings-table.ts'
import { modelByApiId, resolveModel } from '../model/catalog.ts'
import type { Price } from '../model/catalog.ts'
import { clampMaxTokens, priceUsage, priceWorst } from '../model/pricing.ts'
import type { InputRate, PriceModifiers, TokenUsage } from '../model/pricing.ts'
import { INPUT_BOUND, inspectRequest, MIN_CLAMPED_OUTPUT_TOKENS, SEARCH_INPUT_ALLOWANCE } from '../model/request.ts'
import type { Inspected } from '../model/request.ts'
import { createSseTally, stopReasonOfMessage, usageOfMessage } from '../model/tally.ts'
import type { ModelCallUsage, ModelCallWorst } from '../do/brand-agent/ports.ts'
import type { ModelAdmitAnswer, ModelAdmitCall } from '../do/brand-agent/ports.ts'
import type { TokenRefusal } from '../do/brand-agent/tokens.ts'
import type { ModelCallTiming } from '../../shared/contract/runs.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { EgressDeps } from './deps.ts'
import { safeError } from '../safe-error.ts'
import { markOutcome, setAttrs, withSpan } from '../trace/span.ts'
import { callsCustomerRead, createOutputCollector, generationSpan, inputOfRequest, outputOfMessage } from '../trace/generation.ts'
import { CUSTOMER_DETAILS_LEFT_OUT, readCustomerDetails } from '../db/customer-reads.ts'
import { PreSendError } from './gateway.ts'
import type { CallMeta } from './gateway.ts'
import { moveToolList } from './tool-list.ts'
import { mapUpstreamError, messagesError, modelRequestHeaders, ownLimitError, parseJson, readCapped, responseHeaders } from './http.ts'

/** The largest request body the model route takes (8.2). */
export const MODEL_BODY_MAX_BYTES = 32 * 1024 * 1024
/** The start hold every turn reserves (design 9): a byte-bound worst case at or under it is never counted (8.2). */
export const START_HOLD_MICRO = 250_000
/** The count's margin (8.2 step 2): `ceil(count × 1.1) + 1,000`. */
export const countedInput = (count: number) => Math.ceil(count * 1.1) + 1_000
/** How long the gate's own count may take before the call is 503 (8.2 step 2). */
export const COUNT_TIMEOUT_MS = 5_000
/** How often a running call renews its 60 s lease (8.2, N1). */
export const RENEW_EVERY_MS = 20_000
/**
 * How long the upstream may take to answer with its headers. A stream's headers come with `message_start`, before any
 * output, so 2 minutes is ample even when the API queues; a non-streamed answer arrives whole, and 32,000 output tokens
 * at a slow rate take minutes, so it gets the Anthropic SDKs' own default request timeout, 10 minutes. Past it the call
 * is closed cut, so a stalled gateway can't hold one of the turn's 4 slots and its worst case until the turn ends.
 */
export const FIRST_BYTE_TIMEOUT_MS = { stream: 120_000, whole: 600_000 } as const
/**
 * How long a stream may go without a byte. The API sends `ping` events while it works and thinking streams its own
 * deltas, so 5 minutes of silence is a dead stream, not a slow one; closed cut.
 */
export const STREAM_IDLE_TIMEOUT_MS = 300_000

/** The ids a call names to the gateway's log. */
const metaOf = (grant: RunGrant): CallMeta => ({ turnId: grant.turnId, ...(grant.requestId !== undefined ? { requestId: grant.requestId } : {}) })

const ZERO: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0 }

/** `tokenMs`: how long the run token's check took (index.ts), the first of the call's checks before it is sent. */
export async function modelRoute(request: Request, path: string, grant: RunGrant, d: EgressDeps, tokenMs: number): Promise<Response> {
  if (request.method !== 'POST') return messagesError(405, 'invalid_request_error', 'Only POST is allowed here.')
  const isCount = path === '/model/v1/messages/count_tokens'
  if (!isCount && path !== '/model/v1/messages') return messagesError(404, 'not_found_error', 'No such model endpoint.')

  const bytes = await readCapped(request, MODEL_BODY_MAX_BYTES)
  if (bytes === null) return messagesError(413, 'request_too_large', 'The request is over 32 MB.')
  const body = parseJson(bytes)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return messagesError(400, 'invalid_request_error', 'The body is not a JSON object.')
  const model = (body as { model?: unknown }).model
  // The turn's model, its side model and its helpers' model (Stage 1, N6; null when the turn has no helpers), nothing else.
  if (typeof model !== 'string' || (model !== grant.model && model !== grant.sideModel && model !== grant.subagentModel)) {
    return messagesError(403, 'permission_error', 'This turn may not use that model.')
  }
  // The switched-off model: resolveModel decides, from the brand's settings as they are now. The turn's own model goes by
  // the mode the turn runs in; its side and helpers' models by the mode spelled like them (catalog.ts `helperModel`).
  const entry = modelByApiId(model)
  const settingsSince = d.now()
  const settings = await d.settings()
  const settingsMs = Math.max(0, d.now() - settingsSince)
  const resolved = entry ? resolveModel(model === grant.model ? grant.pickerId ?? entry.id : entry.id, settings) : null
  if (!entry || !resolved || 'refused' in resolved) return messagesError(403, 'permission_error', 'model_off')
  const price = entry.price as Price
  // The WebSearch switch (P8a S, S-42), from the brand's settings as they are now: on only when stored true (new brands seed it on; missing row stays off).
  const webSearch = webSearchOn(settings['t:websearch'])

  const headers = modelRequestHeaders(request.headers)
  if (!(headers instanceof Headers)) return messagesError(400, 'invalid_request_error', `anthropic-beta ${headers.refusedBeta.slice(0, 80)} is not allowed`)
  const sent = inChatForm(body as Record<string, unknown>, grant, d)
  if (isCount) return cliCount(sent, headers, grant, d)
  return messages(request, sent, model, headers, grant, price, webSearch, d, { token_ms: tokenMs, settings_ms: settingsMs })
}

/**
 * The request in the form its chat started with: the tool list in `system` for a session marked so, else untouched. The
 * text is the same either way, so the byte bound, the cache rate and the hold taken on the CLI's own form still cover it. A
 * marked chat's request that keeps the CLI's form, or moves without a marker of its own, is logged: rare after the CLI
 * compacts a chat, and on every call it means a new CLI writes the list another way, so the saving is gone.
 */
function inChatForm(body: Record<string, unknown>, grant: RunGrant, d: EgressDeps): Record<string, unknown> {
  if (grant.toolListInSystem !== true) return body
  const list = moveToolList(body)
  const why = list.moved ? (list.marked ? null : 'no_marker') : list.why
  if (why !== null && why !== 'side_call') d.log({ event: 'egress_tool_list', route: 'model', why, turnId: grant.turnId })
  return list.body
}

/** The CLI's own `count_tokens`: unpriced, at most 50 per turn (the BrandAgent counts), then 400. */
async function cliCount(body: object, headers: Headers, grant: RunGrant, d: EgressDeps): Promise<Response> {
  if (!(await d.rpc.noteCountTokens(grant.turnId))) return messagesError(400, 'invalid_request_error', 'count_tokens limit for this turn reached')
  let res: Response
  try {
    res = await d.upstream('/v1/messages/count_tokens', { body: JSON.stringify(body), headers, signal: AbortSignal.timeout(COUNT_TIMEOUT_MS), meta: metaOf(grant) })
  } catch {
    return messagesError(503, 'api_error', 'The model service did not answer.')
  }
  return passBack(res, d)
}

/** An upstream answer that carries no usage (a count): its JSON whole, or its error mapped. */
async function passBack(res: Response, d: EgressDeps): Promise<Response> {
  const h = responseHeaders(res.headers)
  if (res.status >= 300 && res.status < 400) return messagesError(502, 'api_error', 'The model service redirected.')
  if (!res.ok) {
    const mapped = await mapUpstreamError(res, h)
    d.log({ event: 'egress_model_refused', route: 'model', call: 'cli_count', status: res.status, account: mapped.account, ...mapped.foreign })
    return mapped.response
  }
  return new Response(await res.arrayBuffer(), { status: res.status, headers: h })
}

/**
 * The 4xx the API says to send again (its errors page, "Retries", read 2026-12-21): the count not answered now. Not a
 * spend limit, a 429 that no second try gets past.
 */
const COUNT_AGAIN: ReadonlySet<number> = new Set([408, 409, 429])

/**
 * The gate's own count of the projection: the tokens; or the model service's refusal of the request (any other 4xx), as
 * the answer to give when nothing else bounds the call; or `unavailable` (no answer now, which the CLI sends again).
 */
async function countProjection(projection: object, headers: Headers, meta: CallMeta, d: EgressDeps): Promise<number | Response | 'unavailable'> {
  try {
    const res = await d.upstream('/v1/messages/count_tokens', { body: JSON.stringify(projection), headers, signal: AbortSignal.timeout(COUNT_TIMEOUT_MS), meta })
    if (!res.ok) {
      const mapped = await mapUpstreamError(res, responseHeaders(res.headers))
      d.log({ event: 'egress_model_refused', route: 'model', call: 'count', status: res.status, account: mapped.account, ...mapped.foreign })
      if (mapped.spendLimit) return mapped.response
      return res.status < 400 || res.status >= 500 || COUNT_AGAIN.has(res.status) ? 'unavailable' : mapped.response
    }
    const n = ((await res.json()) as { input_tokens?: unknown }).input_tokens
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

/** Whether the byte bound alone can hold a call: a true bound on its input (no guessed PDF pages), within the most one may carry. */
const bytesHold = (insp: Inspected) => !insp.mustCount && insp.byteBound <= INPUT_BOUND

/** A call's worst case with `input` tokens of input (the byte bound or the counted one), the search allowance added. */
function worstAt(insp: Inspected, model: string, price: Price, input: number): ModelCallWorst {
  const search = insp.searchUses * SEARCH_INPUT_ALLOWANCE
  const micro = priceWorst(price, insp.modifiers, { inputTokens: input + search, rate: insp.rate, maxTokens: insp.maxTokens, searchUses: insp.searchUses })
  const modifiers: Record<string, string | number | boolean> = { rate: insp.rate, searchUses: insp.searchUses, fast: insp.modifiers.fast }
  if (insp.modifiers.geo !== null) modifiers.geo = insp.modifiers.geo
  return { model, inputTokens: input + search, maxTokens: insp.maxTokens, modifiers, micro }
}

// A person can read these as the task's last words, but for `budget_wait`, which the CLI sends again.
const overInputBound = () => ownLimitError(400, 'input_too_long', 'This task is too long for the model to read. Start a new task to carry on.')
const budgetWait = () => ownLimitError(503, 'budget_wait', 'budget_wait')
const countUnanswered = () => messagesError(503, 'api_error', "The model service didn't answer. Try again in a moment.")

/** The worst case of a call (8.2 steps 1-4), or the answer that refuses it before admission. */
export async function worstCase(insp: Inspected, model: string, price: Price, headers: Headers, meta: CallMeta, d: EgressDeps): Promise<{ worst: ModelCallWorst; bound: Bound } | Response> {
  let input = insp.byteBound
  let bound: Bound = 'bytes'
  if (!bytesHold(insp) || worstAt(insp, model, price, input).micro > START_HOLD_MICRO) {
    const counted = await countProjection(insp.projection, headers, meta, d)
    if (counted === 'unavailable') return countUnanswered()
    if (typeof counted === 'number') {
      input = countedInput(counted)
      bound = 'counted'
    } else if (!bytesHold(insp)) return counted
  }
  if (input > INPUT_BOUND) return overInputBound()
  return { worst: worstAt(insp, model, price, input), bound }
}

async function messages(request: Request, body: object, model: string, headers: Headers, grant: RunGrant, price: Price, webSearch: boolean, d: EgressDeps, checked: Pick<ModelCallTiming, 'token_ms' | 'settings_ms'>): Promise<Response> {
  const insp = inspectRequest(body, price)
  if ('refused' in insp) return messagesError(400, 'invalid_request_error', insp.refused)
  // A web_search server tool always counts at least one use (request.ts), so this refuses every search request with the
  // switch off, before anything is priced, admitted or sent.
  if (insp.searchUses > 0 && !webSearch) return messagesError(400, 'invalid_request_error', 'web search is off for this brand')
  // Each check's time before the send, in ms (the call's timing, on its span and in the turn's record).
  let since = d.now()
  const lap = () => {
    const now = d.now()
    const ms = Math.max(0, now - since)
    since = now
    return ms
  }
  const firstCase = await worstCase(insp, model, price, headers, metaOf(grant), d)
  if (firstCase instanceof Response) return firstCase
  const first = firstCase.worst
  const countMs = lap()

  const { turnId } = grant
  const { worst, body: sent } = await clampToRoom(insp, first, price, turnId, d)
  const roomMs = lap()
  const callId = d.newCallId()
  const admitted = await d.rpc.admitModelCall(turnId, callId, worst)
  const admitMs = lap()
  // Cancelled while waiting in the gate: no confirm, so an unconfirmed grant is freed at zero (revision 6, M2).
  if (request.signal.aborted) return messagesError(499, 'api_error', 'The caller went away.')
  if ('refused' in admitted) return messagesError(400, 'invalid_request_error', admitted.refused)
  if ('busy' in admitted) return budgetWait()
  const confirmed = await d.rpc.renewModelCall(turnId, callId, { ...ZERO, micro: 0 })
  if ('gone' in confirmed) return messagesError(503, 'api_error', 'The call was closed before it started.')
  const timing: ModelCallTiming = {
    ...checked, count_ms: countMs, room_ms: roomMs, admit_ms: admitMs, confirm_ms: lap(),
    // What the CLI asked for, before the clamp to the room under the cap and before the model's own ceiling.
    asked_max_tokens: (body as { max_tokens: number }).max_tokens,
  }

  const clamped = worst.maxTokens !== first.maxTokens
  // Only with an export sink: the request and the answer are kept for the call's generation span (trace/generation.ts).
  const trace = d.traceSink === undefined ? undefined : { grant, model, body: sent, bound: firstCase.bound }
  const lease = new CallLease(request, turnId, callId, worst, price, insp.modifiers, clamped, timing, d, trace)
  return sendLeased(lease, { model, grant, callId, worst, clamped, timing, sent, headers }, d)
}

/**
 * The call's span runs from the send to the close, which for a stream comes after this answer is returned: the span
 * waits on the close (kept alive by `waitUntil`), and the send runs inside it so the upstream fetch is its child.
 */
function sendLeased(lease: CallLease, c: { model: string; grant: RunGrant; callId: string; worst: ModelCallWorst; clamped: boolean; timing: ModelCallTiming; sent: Record<string, unknown>; headers: Headers; bound?: Bound }, d: EgressDeps): Promise<Response> {
  let answer!: Promise<Response>
  d.waitUntil(withSpan('egress.model', {
    'gen_ai.request.model': c.model, 'inhouse.turn_id': c.grant.turnId, 'inhouse.request_id': c.grant.requestId, 'inhouse.call_id': c.callId,
    'inhouse.stream': c.sent.stream === true, 'inhouse.clamped': c.clamped, 'inhouse.worst_micro': c.worst.micro,
    ...(c.bound === undefined ? {} : { 'inhouse.bound': c.bound }),
    ...Object.fromEntries(Object.entries(c.timing).map(([k, v]) => [`inhouse.t.${k}`, v])),
  }, span => {
    lease.span = span
    answer = lease.run(c.sent, c.headers, c.sent.stream === true, metaOf(c.grant))
    return lease.done
  }))
  return answer
}

/** The bound a call's worst case was held on (`ADMIT_ONE_CALL`): the loose byte bound, or the count. */
type Bound = 'bytes' | 'counted'

/**
 * The model route with `ADMIT_ONE_CALL`: one BrandAgent call (`admitModel`) before a model call is sent, instead of the
 * token check, the settings read, the room, the admission and the confirm. The upstream count runs only when the byte
 * bound can't be held: first when the request must be counted (`mustCount`), its byte bound is over `INPUT_BOUND` or it
 * may search (the token and the turn's switches are checked before the count goes upstream), or when the gate answers `count`
 * (refused on the byte bound, or over a quarter of the room). Nothing waits, clamps, refuses or fences on the byte bound:
 * only the counted worst case may. A request refused before the one call has its token checked first, so a caller
 * without a good token is always told 401, and the turn's model 403, before anything else. The CLI's own count isn't a
 * model call: it's checked as before.
 */
export async function modelRouteOneCall(request: Request, path: string, tokenHash: string, d: EgressDeps, refused: (why: TokenRefusal) => Response): Promise<Response> {
  if (path === '/model/v1/messages/count_tokens') {
    const since = d.now()
    const checked = await d.rpc.checkRunToken(tokenHash, 'model')
    if ('refused' in checked) return refused(checked.refused)
    return modelRoute(request, path, checked, d, Math.max(0, d.now() - since))
  }
  let model: unknown
  const early = async (answer: Response): Promise<Response> => {
    const checked = await d.rpc.checkRunToken(tokenHash, 'model')
    if ('refused' in checked) return refused(checked.refused)
    if (typeof model === 'string' && model !== checked.model && model !== checked.sideModel && model !== checked.subagentModel) return notThisModel()
    return answer
  }
  if (request.method !== 'POST') return early(messagesError(405, 'invalid_request_error', 'Only POST is allowed here.'))
  if (path !== '/model/v1/messages') return early(messagesError(404, 'not_found_error', 'No such model endpoint.'))
  const bytes = await readCapped(request, MODEL_BODY_MAX_BYTES)
  if (bytes === null) return early(messagesError(413, 'request_too_large', 'The request is over 32 MB.'))
  const body = parseJson(bytes)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return early(messagesError(400, 'invalid_request_error', 'The body is not a JSON object.'))
  model = (body as { model?: unknown }).model
  const entry = modelByApiId(model)
  if (typeof model !== 'string' || !entry) return early(notThisModel())
  const headers = modelRequestHeaders(request.headers)
  if (!(headers instanceof Headers)) return early(messagesError(400, 'invalid_request_error', `anthropic-beta ${headers.refusedBeta.slice(0, 80)} is not allowed`))
  const price = entry.price as Price
  const insp = inspectRequest(body, price)
  if ('refused' in insp) return early(messagesError(400, 'invalid_request_error', insp.refused))

  let since = d.now()
  let admitMs = 0
  let countMs = 0
  const ask = async (call: ModelAdmitCall): Promise<{ callId: string; a: ModelAdmitAnswer }> => {
    const callId = d.newCallId()
    const a = await d.rpc.admitModel({ tokenHash, callId, model, searches: insp.searchUses > 0, call })
    admitMs += Math.max(0, d.now() - since)
    since = d.now()
    return { callId, a }
  }
  // A call that may search is counted first: on the loose byte bound it could ride (granted beside its extend, gate.ts),
  // and a ride runs unheld until the ledger answers, so a search near the cap could go out and bill past it.
  const countFirst = !bytesHold(insp) || insp.searchUses > 0
  let bound: Bound = 'bytes'
  let { callId, a } = await ask(countFirst ? { kind: 'check' } : { kind: 'bytes', worst: worstAt(insp, model, price, insp.byteBound) })
  if ('count' in a) {
    const counted = await countProjection(a.grant.toolListInSystem ? moveToolList(insp.projection).body : insp.projection, headers, metaOf(a.grant), d)
    countMs = Math.max(0, d.now() - since)
    since = d.now()
    if (counted === 'unavailable') return countUnanswered()
    if (request.signal.aborted) return messagesError(499, 'api_error', 'The caller went away.')
    if (typeof counted !== 'number') {
      // The count refused the request (a 4xx). When its bytes can't hold it either, that refusal is the answer: nothing
      // measured its input, so it's never called too long. Else the byte bound is all there is, held loose: a gate that
      // still wants a count has no room for it on its bytes, so the refusal is the answer then too (sending the same
      // call again would only be refused again), never a refused or fenced turn.
      if (!bytesHold(insp)) return counted
      if (insp.searchUses > 0) {
        // A call that may search never rides: the byte bound (a true upper bound on its prompt) is held firm, as a
        // count would be, so it waits, is refused or fences the turn on the cap like any counted call, and still goes
        // out when the count alone fails.
        ;({ callId, a } = await ask({ kind: 'counted', worst: worstAt(insp, model, price, insp.byteBound), clamp: null }))
        if ('count' in a) throw new Error('the gate answered count for a firm call')
      } else {
        ;({ callId, a } = await ask({ kind: 'bytes', worst: worstAt(insp, model, price, insp.byteBound) }))
        if ('count' in a) return counted
      }
    } else {
      const input = countedInput(counted)
      if (input > INPUT_BOUND) return overInputBound()
      bound = 'counted'
      const clamp = insp.maxTokens <= MIN_CLAMPED_OUTPUT_TOKENS || insp.searchUses > 0 ? null : { rate: insp.rate, modifiers: insp.modifiers }
      ;({ callId, a } = await ask({ kind: 'counted', worst: worstAt(insp, model, price, input), clamp }))
      if ('count' in a) throw new Error('the gate answered count for a counted call')
    }
  }
  if ('token' in a) return refused(a.token)
  if ('wrongModel' in a) return notThisModel()
  if ('searchOff' in a) return messagesError(400, 'invalid_request_error', 'web search is off for this brand')
  if ('refused' in a) return messagesError(400, 'invalid_request_error', a.refused)
  if ('busy' in a) return budgetWait()
  if ('gone' in a) return messagesError(503, 'api_error', 'The call was closed before it started.')
  if (!('granted' in a)) throw new Error('the one check answered count after the count')

  const { grant, worst } = a
  // Every check is inside the one call: its time is `admit_ms` (both calls when the request was counted).
  const timing: ModelCallTiming = {
    token_ms: 0, settings_ms: 0, count_ms: countMs, room_ms: 0, admit_ms: admitMs, confirm_ms: 0,
    asked_max_tokens: (body as { max_tokens: number }).max_tokens,
  }
  const clamped = worst.maxTokens !== insp.maxTokens
  const formed = inChatForm(insp.body, grant, d)
  const sent = clamped ? { ...formed, max_tokens: worst.maxTokens } : formed
  const trace = d.traceSink === undefined ? undefined : { grant, model, body: sent, bound }
  // Confirmed in the one call: a caller gone by now is released `unsent` by the lease's run, at zero.
  const lease = new CallLease(request, grant.turnId, callId, worst, price, insp.modifiers, clamped, timing, d, trace, { kind: bound, rate: insp.rate, searchUses: insp.searchUses }, a.unheld === true)
  return sendLeased(lease, { model, grant, callId, worst, clamped, timing, sent, headers, bound }, d)
}

const notThisModel = () => messagesError(403, 'permission_error', 'This turn may not use that model.')

/**
 * A lone call whose worst case doesn't fit what's left under the cap is sent with `max_tokens` clamped to fit, down
 * to `MIN_CLAMPED_OUTPUT_TOKENS`, and priced at the clamped value, so its hold is still its real worst case (output,
 * thinking included, can't pass `max_tokens`). No `thinking.budget_tokens` has to stay under the clamped value: the API
 * answers 400 to one on Claude 4.7 and later, which every catalogue model is. Anthropic docs, read 2026-12-27:
 * platform.claude.com/docs/en/build-with-claude/extended-thinking ("only `max_tokens` is a hard limit").
 * Unclamped when it fits, isn't alone, or can't fit even at the floor: admission then decides as before. Never clamped
 * when it can run web search: `SEARCH_INPUT_ALLOWANCE` is a stated allowance for what the results add, not an upstream
 * limit, so such a call keeps its full worst case and is refused (`cap_reached`) when that doesn't fit, rather than
 * going out with less room under the cap than its searches may bill.
 */
async function clampToRoom(insp: Inspected, worst: ModelCallWorst, price: Price, turnId: string, d: EgressDeps): Promise<{ worst: ModelCallWorst; body: Record<string, unknown> }> {
  const asIs = { worst, body: insp.body }
  if (insp.maxTokens <= MIN_CLAMPED_OUTPUT_TOKENS || insp.searchUses > 0) return asIs
  let room: number | null
  try {
    room = await d.rpc.modelRoom(turnId, worst.micro)
  } catch (e) {
    // The room read failed (the BrandAgent or its ledger read down): no clamp, so admission decides as asked, with its retry.
    d.log({ event: 'egress_model_room_failed', route: 'model', error: safeError(e) })
    return asIs
  }
  if (room === null) return asIs
  const priced = { inputTokens: worst.inputTokens, rate: insp.rate, searchUses: insp.searchUses }
  const maxTokens = clampMaxTokens(price, insp.modifiers, priced, insp.maxTokens, MIN_CLAMPED_OUTPUT_TOKENS, room)
  if (maxTokens === null) return asIs
  return {
    worst: { ...worst, maxTokens, micro: priceWorst(price, insp.modifiers, { ...priced, maxTokens }) },
    body: { ...insp.body, max_tokens: maxTokens },
  }
}

/**
 * How a call closes. `unsent`: no upstream request went out (a connect failure, the caller gone before the send), so
 * nothing was billed: zero, not cut. `refused`: the model service or the gateway refused it before a generation, which
 * bills nothing (`mapUpstreamError`): zero, marked `refused` for the trace. `tally`: the answer is whole and carried its
 * usage: priced from it. `cut`: anything else after the send (aborted, cancelled, timed out, lease gone, no final event,
 * no usage): priced at the larger of its admitted worst case (8.3) and its running tally (search results past the
 * allowance can pass the worst case).
 */
type CloseKind = 'unsent' | 'refused' | 'tally' | 'cut'

/** One admitted, confirmed call: sent once, renewed every 20 s, closed exactly once. */
class CallLease {
  private closed: CloseKind | null = null
  private readonly upstreamAbort = new AbortController()
  /** Settles once the call is closed (its span ends then). */
  readonly done: Promise<void>
  /** The call's span: its outcome, usage and timings are set on it at the close. */
  span: Span | undefined
  /** The upstream's answer: its status and how long its headers took from the send. */
  private upstreamStatus: number | undefined
  private firstByteMs: number | undefined
  private resolveDone!: () => void
  private timer: ReturnType<typeof setInterval> | undefined
  private usage: () => TokenUsage = () => ZERO
  /** True once the answer is whole and carried its usage: a late abort or cancel then closes from the tally. */
  private whole: () => boolean = () => false
  /** The answer's `stop_reason` once known (S-45: a clamped call stopped at `max_tokens` was cut by the cap). */
  private stopReason: () => string | null = () => null
  private readonly onAbort = () => void this.close(this.whole() ? 'tally' : 'cut')
  /** When the request went upstream (unset: never sent). */
  private sentAtMs: number | undefined
  /** The answer as the generation span shows it (only with a trace). */
  private output: () => unknown = () => undefined

  private readonly request: Request
  private readonly turnId: string
  private readonly callId: string
  private readonly worst: ModelCallWorst
  private readonly price: Price
  private readonly modifiers: PriceModifiers
  /** Sent with `max_tokens` clamped to the room left under the cap (S-45, `clampToRoom`). */
  private readonly clamped: boolean
  /** The call's checks before it was sent: told to the BrandAgent with the close, for the turn's timing record. */
  private readonly timing: ModelCallTiming
  private readonly d: EgressDeps
  /** What the call's generation span needs beyond the lease's own facts; absent when nothing is exported. */
  private readonly trace: { grant: RunGrant; model: string; body: Record<string, unknown>; bound: Bound } | undefined
  /**
   * The bound its worst case was held on (`ADMIT_ONE_CALL` only): real input past the held input is logged, and a cut
   * on the loose byte bound is priced on the real input once the stream told it. With the request's rate and searches.
   */
  private readonly bound: { kind: Bound; rate: InputRate; searchUses: number } | undefined
  /** True once the answer told the call's real input (a stream's `message_start`). */
  private inputKnown: () => boolean = () => false
  /**
   * Granted beside its extend (`unheld`): the first renew goes out beside the request and says whether it's held. True
   * until a renew answers `ok`: till then a renew that fails stops the call (its money may never be held).
   */
  private unheld: boolean

  constructor(request: Request, turnId: string, callId: string, worst: ModelCallWorst, price: Price, modifiers: PriceModifiers, clamped: boolean, timing: ModelCallTiming, d: EgressDeps, trace?: { grant: RunGrant; model: string; body: Record<string, unknown>; bound: Bound }, bound?: { kind: Bound; rate: InputRate; searchUses: number }, unheld = false) {
    this.request = request
    this.turnId = turnId
    this.callId = callId
    this.worst = worst
    this.price = price
    this.modifiers = modifiers
    this.clamped = clamped
    this.timing = timing
    this.d = d
    this.trace = trace
    this.bound = bound
    this.unheld = unheld
    this.done = new Promise(r => (this.resolveDone = r))
    // The close outlives the response (`waitUntil`), and runs when the caller drops its request.
    d.waitUntil(this.done)
    this.timer = d.setInterval(() => void this.renew(), RENEW_EVERY_MS)
  }

  private priced(u: TokenUsage): ModelCallUsage {
    return { ...u, micro: priceUsage(this.price, this.modifiers, u) }
  }

  private async renew(): Promise<void> {
    if (this.closed) return
    try {
      const a = await this.d.rpc.renewModelCall(this.turnId, this.callId, this.priced(this.usage()))
      // The lease closed the call: stop the upstream at once. The close still goes out (answered `gone`, priced once).
      if ('gone' in a) await this.close('cut')
      else this.unheld = false
    } catch (e) {
      this.d.log({ event: 'egress_renew_failed', route: 'model', error: e instanceof Error ? e.name : 'unknown' })
      // No word that its money is held: stopped, never left to run unheld until the next renew.
      if (this.unheld) await this.close('cut')
    }
  }

  /** Closes the call once (see `CloseKind`). */
  async close(kind: CloseKind): Promise<void> {
    if (this.closed) return
    this.closed = kind
    if (this.timer !== undefined) this.d.clearInterval(this.timer)
    this.request.signal.removeEventListener('abort', this.onAbort)
    if (kind === 'cut') this.upstreamAbort.abort()
    const tally = this.priced(this.usage())
    const realInput = tally.inputTokens + tally.cacheWrite5mTokens + tally.cacheWrite1hTokens + tally.cacheReadTokens
    // A stream cut on the loose byte bound after it told its real input: the worst case on that input, as a counted call
    // would hold it (the byte bound can be several times the real input). Before that, nothing better is known.
    const b = this.bound
    const cutWorst = kind === 'cut' && b?.kind === 'bytes' && this.inputKnown()
      ? priceWorst(this.price, this.modifiers, { inputTokens: realInput + b.searchUses * SEARCH_INPUT_ALLOWANCE, rate: b.rate, maxTokens: this.worst.maxTokens, searchUses: b.searchUses })
      : undefined
    const usage: ModelCallUsage =
      kind === 'unsent' ? { ...ZERO, micro: 0 }
      : kind === 'refused' ? { ...ZERO, micro: 0, refused: true }
      : kind === 'cut' ? { ...tally, micro: Math.max(cutWorst ?? this.worst.micro, tally.micro) }
      : tally
    // A whole answer the model stopped at a `max_tokens` the cap clamped: the cap cut it (the turn keeps that, S-45).
    const capCut = this.clamped && kind === 'tally' && this.stopReason() === 'max_tokens'
    // A call that went out clamped may end short because of the cap, whether or not it reached its clamped max_tokens.
    const clamped = this.clamped && kind !== 'unsent' && kind !== 'refused'
    // The bound held less input than the call read (search results past their allowance, a bound that didn't hold): the
    // price is still from the usage (a cut at the larger of its hold and its tally), so the cap holds; the bound is logged.
    if (this.bound !== undefined && realInput > this.worst.inputTokens) {
      this.d.log({ event: 'egress_model_over_bound', route: 'model', bound: this.bound.kind, held_input: this.worst.inputTokens, real_input: realInput })
    }
    if (this.span) {
      setAttrs(this.span, {
        'http.response.status_code': this.upstreamStatus, 'inhouse.first_byte_ms': this.firstByteMs,
        'gen_ai.usage.input_tokens': usage.inputTokens, 'gen_ai.usage.output_tokens': usage.outputTokens,
        'gen_ai.usage.cache_read.input_tokens': usage.cacheReadTokens, 'gen_ai.usage.cache_creation.input_tokens': usage.cacheWrite5mTokens + usage.cacheWrite1hTokens,
        'inhouse.cost_micro': usage.micro, 'inhouse.cap_cut': capCut,
      })
      // Only a whole answer is a success: a cut, a refusal, a call never sent, and a 3xx (closed as `tally` at zero) fail.
      const redirected = this.upstreamStatus !== undefined && this.upstreamStatus >= 300
      markOutcome(this.span, kind === 'tally' && redirected ? 'redirected' : kind, kind !== 'tally' || redirected)
    }
    const endMs = this.d.now()
    // A task that read customer details sends its generations without content: the request holds the read's answer, and
    // the model's answer may repeat it. Known at once when this call names such a read; else asked of the access log
    // beside the release, so the close waits on neither twice. A log that can't be read says it did.
    const output = this.output()
    const bare = this.trace === undefined ? false
      : callsCustomerRead(this.trace.body.messages) || callsCustomerRead([output]) ? true
      : readCustomerDetails(this.d.db, this.trace.grant.chatId).catch(() => true)
    let leftOut = true
    try {
      await this.d.rpc.releaseModelCall(this.turnId, this.callId, { usage, cut: kind === 'cut', ...(clamped ? { clamped: true as const } : {}), ...(capCut ? { capCut: true as const } : {}), timing: this.timing, ...(cutWorst === undefined ? {} : { cutWorst }) })
    } catch (e) {
      // The lease closes it instead (priced by the cut-stream rule).
      this.d.log({ event: 'egress_release_failed', route: 'model', error: e instanceof Error ? e.name : 'unknown' })
    } finally {
      leftOut = await bare
      this.resolveDone()
    }
    // After the release and the answer: building and scrubbing the generation costs CPU that neither should wait on.
    this.exportGeneration(kind, usage, endMs, output, leftOut)
  }

  /** The call's generation, handed to the export sink (sent after the answer, never in its way). */
  private exportGeneration(kind: CloseKind, usage: ModelCallUsage, endMs: number, output: unknown, leftOut: boolean): void {
    const sink = this.d.traceSink
    if (sink === undefined || this.trace === undefined) return
    const { grant, model, body } = this.trace
    let span
    try {
      span = generationSpan({
        turnId: this.turnId, callId: this.callId, chatId: grant.chatId, memberId: grant.memberId,
        ...(grant.requestId !== undefined ? { requestId: grant.requestId } : {}), model,
        startMs: this.sentAtMs ?? endMs, endMs, close: kind,
        ...(this.upstreamStatus !== undefined ? { status: this.upstreamStatus } : {}),
        ...(this.firstByteMs !== undefined ? { firstByteMs: this.firstByteMs } : {}),
        maxTokens: this.worst.maxTokens, held: { inputTokens: this.worst.inputTokens, bound: this.trace.bound }, usage, micro: usage.micro,
        ...(leftOut ? { input: { leftOut: CUSTOMER_DETAILS_LEFT_OUT }, output: { leftOut: CUSTOMER_DETAILS_LEFT_OUT } } : { input: inputOfRequest(body), output }),
      })
    } catch (e) {
      this.d.log({ event: 'trace_export_failed', status: 'build', error: safeError(e) })
      return
    }
    sink([span])
  }

  /** The answer for a call this lease already closed (the caller gone, a timeout, the lease gone). */
  private closedAnswer(): Response {
    return this.request.signal.aborted ? messagesError(499, 'api_error', 'The caller went away.') : messagesError(504, 'api_error', 'The model service did not answer in time.')
  }

  async run(body: object, headers: Headers, stream: boolean, meta: CallMeta): Promise<Response> {
    // Gone during the confirm, or before the send: nothing went upstream.
    if (this.request.signal.aborted) {
      await this.close('unsent')
      return messagesError(499, 'api_error', 'The caller went away.')
    }
    this.request.signal.addEventListener('abort', this.onAbort)
    const firstByte = this.d.setTimeout(() => {
      this.d.log({ event: 'egress_model_timeout', route: 'model', phase: 'first_byte' })
      void this.close('cut')
    }, stream ? FIRST_BYTE_TIMEOUT_MS.stream : FIRST_BYTE_TIMEOUT_MS.whole)
    let res: Response
    const sentAt = this.d.now()
    this.sentAtMs = sentAt
    // Its extend still out: a renew sent beside the request is answered once the ledger holds the call's money, `gone`
    // when it refused (the gate cut the call), and the close then stops the request wherever it is.
    if (this.unheld) void this.renew()
    try {
      res = await this.d.upstream('/v1/messages', { body: JSON.stringify(body), headers, signal: this.upstreamAbort.signal, meta })
      this.upstreamStatus = res.status
      this.firstByteMs = Math.max(0, this.d.now() - sentAt)
    } catch (e) {
      this.d.clearTimeout(firstByte)
      if (this.closed) return this.closedAnswer()
      // Only a failure known to come before the send is free. A fetch that rejects can't tell "never sent" from "reset
      // after the model ran" (a whole answer's headers come only after the generation), so it's booked at the worst case.
      await this.close(e instanceof PreSendError ? 'unsent' : 'cut')
      return messagesError(502, 'api_error', 'The model service failed.')
    }
    this.d.clearTimeout(firstByte)
    if (this.closed) {
      await res.body?.cancel().catch(() => undefined)
      return this.closedAnswer()
    }
    const h = responseHeaders(res.headers)
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel()
      await this.close('tally')
      return messagesError(502, 'api_error', 'The model service redirected.')
    }
    if (!res.ok) {
      // A refusal before any generation bills nothing: closed at zero, marked refused. Any other error (a gateway 5xx or
      // 524 after forwarding) may follow a generation the model billed: cut, and logged by its status and body's shape.
      const mapped = await mapUpstreamError(res, h)
      this.d.log({ event: 'egress_model_refused', route: 'model', call: 'message', status: res.status, account: mapped.account, ...mapped.foreign })
      if (!mapped.refused) this.d.log({ event: 'egress_model_error_cut', route: 'model', status: res.status, shape: mapped.shape })
      await this.close(mapped.refused ? 'refused' : 'cut')
      return mapped.response
    }
    const streamed = (res.headers.get('content-type') ?? '').includes('text/event-stream')
    if (!streamed) {
      try {
        const text = await res.text()
        let json: unknown
        try {
          json = JSON.parse(text)
        } catch {
          json = undefined
        }
        if (json === undefined) {
          await this.close('cut')
          return messagesError(502, 'api_error', 'The model service answered something unreadable.')
        }
        const usage = usageOfMessage(json)
        if (usage === null) {
          // A 200 with no usage can't be priced from itself: booked at the worst case, and logged.
          this.d.log({ event: 'egress_model_no_usage', route: 'model', shape: 'json' })
          await this.close('cut')
        } else {
          this.usage = () => usage
          this.stopReason = () => stopReasonOfMessage(json)
          if (this.trace) this.output = () => outputOfMessage(json)
          await this.close('tally')
        }
        return new Response(text, { status: res.status, headers: h })
      } catch {
        await this.close('cut')
        return this.closed === 'cut' && this.request.signal.aborted ? this.closedAnswer() : messagesError(502, 'api_error', 'The model service failed.')
      }
    }
    return this.stream(res, h)
  }

  private stream(res: Response, h: Headers): Response {
    const tally = createSseTally()
    this.usage = () => tally.usage()
    this.whole = () => tally.complete && tally.sawFinalUsage
    this.inputKnown = () => tally.sawUsage
    this.stopReason = () => tally.stopReason
    const collector = this.trace ? createOutputCollector() : undefined
    if (collector) this.output = () => collector.output()
    const reader = res.body!.getReader()
    const end = async () => {
      if (tally.complete && !tally.sawUsage) this.d.log({ event: 'egress_model_no_usage', route: 'model', shape: 'stream' })
      await this.close(this.whole() ? 'tally' : 'cut')
    }
    const out = new ReadableStream<Uint8Array>({
      pull: async c => {
        const idle = this.d.setTimeout(() => {
          this.d.log({ event: 'egress_model_timeout', route: 'model', phase: 'idle' })
          void this.close('cut')
          void reader.cancel().catch(() => undefined)
        }, STREAM_IDLE_TIMEOUT_MS)
        try {
          const { done, value } = await reader.read()
          this.d.clearTimeout(idle)
          // Cut while reading (the idle timer, the lease gone): the caller sees an error, never a clean end.
          if (this.closed === 'cut') {
            c.error(new Error('the model stream was cut'))
            return
          }
          if (done) {
            // A clamped call's close may say the cap cut its answer, which the turn's end reads: the gate hears it before
            // the caller sees the answer end, or the end could land first and blame something else.
            if (this.clamped) await end()
            c.close()
            if (!this.clamped) await end()
            return
          }
          tally.push(value)
          collector?.push(value)
          c.enqueue(value)
        } catch (e) {
          this.d.clearTimeout(idle)
          await this.close('cut')
          c.error(e)
        }
      },
      cancel: async () => {
        await this.close(this.whole() ? 'tally' : 'cut')
        await reader.cancel().catch(() => undefined)
      },
    })
    return new Response(out, { status: res.status, headers: h })
  }
}
