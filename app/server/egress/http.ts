// The egress's own answers and header rules (p3-design 8.1). Nothing here reads a token, a key or a body into a log.
import { SUPPORT_LINE } from '../../shared/support-contact.ts'
import type { OwnLimit } from '../../shared/protocol/index.ts'
import type { EgressRoute } from '../do/brand-agent/tokens.ts'
import type { EgressDeps } from './deps.ts'

/** The header the root runner's proxy adds (app/runner/src/proxy/server.ts `RUN_TOKEN_HEADER`). Never forwarded. */
export const RUN_TOKEN_HEADER = 'x-inhouse-run-token'

/** The Messages API's error types (https://platform.claude.com/docs/en/api/errors, read 2026-12-21). */
export type MessagesErrorType =
  | 'invalid_request_error' | 'authentication_error' | 'billing_error' | 'permission_error' | 'not_found_error' | 'request_too_large'
  | 'rate_limit_error' | 'api_error' | 'overloaded_error'

const ERROR_TYPES: readonly MessagesErrorType[] = [
  'invalid_request_error', 'authentication_error', 'billing_error', 'permission_error', 'not_found_error', 'request_too_large', 'rate_limit_error',
  'api_error', 'overloaded_error',
]

/** An error in the Messages API's shape: `{ type: 'error', error: { type, message } }`, nothing else. */
export function messagesError(status: number, type: MessagesErrorType, message: string, headers?: Headers): Response {
  const h = new Headers(headers)
  h.set('content-type', 'application/json')
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: h })
}

/** A refusal at one of the gate's own limits: its code goes to the run's end with it (the CLI copies it onto its result), so nothing blames the model service. */
export function ownLimitError(status: 400 | 503, limit: OwnLimit, message: string): Response {
  return Response.json({ type: 'error', error: { type: typeForStatus(status), message, details: { error_code: limit } } }, { status })
}

/** The type a status maps to when the upstream's own type isn't one of the documented ones. */
function typeForStatus(status: number): MessagesErrorType {
  if (status === 400) return 'invalid_request_error'
  if (status === 401) return 'authentication_error'
  if (status === 402) return 'billing_error'
  if (status === 403) return 'permission_error'
  if (status === 404) return 'not_found_error'
  if (status === 413) return 'request_too_large'
  if (status === 429) return 'rate_limit_error'
  if (status === 529) return 'overloaded_error'
  return 'api_error'
}

/** What the person reads when our account can't be served: nothing is wrong with their request. */
const ACCOUNT_LIMIT_MESSAGE = "The model service isn't taking requests right now. Try again later."

/** The fixed message per type: an upstream's own text can carry internal detail (8.1), so only these go back... */
const FIXED_MESSAGE: Record<MessagesErrorType, string> = {
  invalid_request_error: 'The model refused the request.',
  authentication_error: ACCOUNT_LIMIT_MESSAGE,
  billing_error: ACCOUNT_LIMIT_MESSAGE,
  permission_error: 'The model service refused the request.',
  not_found_error: 'The model service has no such resource.',
  request_too_large: 'The request is too large.',
  rate_limit_error: 'The model service is rate limiting; try again shortly.',
  api_error: 'The model service failed.',
  overloaded_error: 'The model service is overloaded; try again shortly.',
}
/** ...except an `invalid_request_error`'s message, which the CLI reads (a prompt too long), capped and single-line. */
const PASSED_MESSAGE_MAX = 500
/** A message that reveals the account's state (credit, billing, keys, limits) gets the fixed text instead. */
const ACCOUNT_STATE = /\b(credits?|balance|billing|payments?|invoices?|plans?|quotas?|spend(ing)?|organi[sz]ations?|workspaces?|accounts?|api[ _-]?keys?|usage limits?)\b/i
/**
 * Our account can't be served: the API answers a 400 `invalid_request_error` or a 429 `rate_limit_error` once credit
 * runs out or a spend limit is reached, and a 402 for billing (its errors page, read 2026-12-21). Narrower
 * than `ACCOUNT_STATE`, whose words a refused request can hold too (a tool field named `account`).
 */
const ACCOUNT_LIMIT = /\b(credit balance|usage limits?|spend(ing)? (limit|cap)s?)\b/i
/** The code a 429 carries at the usage tier's spend cap; one for our rate has none, and passes by itself. */
const SPEND_CAP_CODE = 'enforced_spend_limit_reached'

/**
 * The statuses that only ever come before a generation, whoever answers: the API or the AI Gateway in front of it, whose
 * bodies aren't the API's. Docs read 2026-12-22: platform.claude.com/docs/en/api/errors, and the gateway's
 * reference/troubleshooting, features/policies, features/spend-limits and features/rate-limiting. 401: the credentials;
 * 402: the credit; 404: no such model or route; 413: the request is too large; 429: a rate or spend limit, checked
 * before the request is forwarded. One can't be the last of several tries, the first of them billed: every call goes out
 * with `cf-aig-max-attempts: 1` (gateway.ts), which overrides the gateway's own retries.
 * Left out, so booked at the worst case unless the API's own body says it refused: 400 (the gateway also answers it when
 * its data-loss check blocks a finished answer, or when the provider never answered), 403 (its guardrails can block a
 * finished answer too, and the docs don't give that status), 529 (the docs don't say one without the API's body ran
 * nothing) and every other status.
 */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([401, 402, 404, 413, 429])

/** What an error's body looks like, for the log: never any of its content. */
export type ErrorShape = 'anthropic' | 'gateway' | 'html' | 'empty' | 'other'

interface ErrorItem { type?: unknown; message?: unknown; details?: { error_code?: unknown } | null }
interface ErrorBody { type?: unknown; success?: unknown; message?: unknown; error?: ErrorItem | null; errors?: unknown }

/**
 * An error's body: its JSON (null when it isn't an object), its shape, and its text when it's plain text. A body that
 * breaks off while it's read is `other`.
 */
async function readError(res: Response): Promise<{ body: ErrorBody | null; shape: ErrorShape; plain?: string }> {
  let text: string
  try {
    text = (await res.text()).trim()
  } catch {
    return { body: null, shape: 'other' }
  }
  if (text === '') return { body: null, shape: 'empty' }
  if (text.startsWith('<')) return { body: null, shape: 'html' }
  const json = parseJson(new TextEncoder().encode(text))
  if (typeof json !== 'object' || json === null) return { body: null, shape: 'other', plain: text }
  const body = json as ErrorBody
  return { body, shape: body.type === 'error' && typeof body.error?.type === 'string' ? 'anthropic' : body.success === false ? 'gateway' : 'other' }
}

/** A field that holds one error or a list of them: the first. */
const firstOf = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v)
const messageOf = (v: unknown): unknown => (typeof v === 'object' && v !== null ? (v as ErrorItem).message : v)

/**
 * A spending limit named in an error that isn't the API's own. The gateway's documented 429 says "Spending limit exceeded"
 * as the error's message (its features/policies page), but its older spend limits page gives no body, so its text is looked
 * for wherever an error's text sits. A rate limit names no spending, so it never matches.
 */
const SPEND_LIMIT = /(?<![a-z])spend(ing)?[\s_-]*(limit|cap)s?(?![a-z])/i
const namesSpendLimit = (body: ErrorBody | null, plain: string | undefined): boolean =>
  [messageOf(firstOf(body?.error)), messageOf(firstOf(body?.errors)), body?.message, plain].some(t => typeof t === 'string' && SPEND_LIMIT.test(t))

const KEYS_MAX = 8
/** An object's first few field names, for the log. One that doesn't read as a field name (odd or long) could carry content: `?`. */
const keyNames = (v: unknown): string[] =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.keys(v).slice(0, KEYS_MAX).map(k => (/^[A-Za-z0-9_-]{1,40}$/.test(k) ? k : '?')) : []

/** An error's code for the log: a short whole number, as the gateway's are; any other value could carry content: `?`. */
const codeOf = (v: unknown): number | '?' => ((typeof v === 'number' || typeof v === 'string') && /^\d{1,6}$/.test(`${v}`) ? Number(v) : '?')
/** The first few items of an error's `errors` list, for the log: each one's code and field names, never its text. */
const errorItems = (v: unknown): Pick<UpstreamError['foreign'], 'errors'> =>
  Array.isArray(v) && v.length > 0
    ? { errors: v.slice(0, KEYS_MAX).map((item: { code?: unknown } | null) => ({ ...(item?.code === undefined ? {} : { code: codeOf(item.code) }), keys: keyNames(item) })) }
    : {}

/** What the person reads then: no wait or retry helps, only our raising the limit does. */
export const GATEWAY_SPEND_LIMIT_MESSAGE = `The service's spending limit is reached, so your Inhouse agent can't answer right now. ${SUPPORT_LINE}`

export interface UpstreamError {
  response: Response
  /** Nothing was generated, so nothing is billed: the API's own error, or a status in `REFUSED_STATUSES`. */
  refused: boolean
  shape: ErrorShape
  /** Refused for our account's credit or limit (`ACCOUNT_LIMIT`), for the log. */
  account: boolean
  /** A 429 at a spend limit, the API's or the gateway's: sending it again can't help. */
  spendLimit: boolean
  /** For the log, when the body isn't the API's own: its shape, its field names and its `errors` items, never any text. */
  foreign: { shape?: ErrorShape; keys?: string[]; error_keys?: string[]; errors?: { code?: number | '?'; keys: string[] }[] }
}

/**
 * An upstream error answer mapped to the Messages API's error shape (8.1): its status, a documented type (its own when
 * it's one, else the status's), and a message: the upstream's own only for `invalid_request_error`, else a fixed one.
 * A 429 at a spend limit, the API's or the gateway's, goes back as a 400, which the CLI doesn't send again (it retries a
 * 429 for close to a minute), without the upstream's headers, which can ask for a retry.
 */
export async function mapUpstreamError(res: Response, headers: Headers): Promise<UpstreamError> {
  const { body, shape, plain } = await readError(res)
  const foreign = shape === 'anthropic' ? {} : { shape, keys: keyNames(body), error_keys: keyNames(firstOf(body?.error)), ...errorItems(body?.errors) }
  if (res.status === 429 && shape !== 'anthropic' && namesSpendLimit(body, plain)) {
    return { response: messagesError(400, 'invalid_request_error', GATEWAY_SPEND_LIMIT_MESSAGE), refused: true, shape, account: true, spendLimit: true, foreign }
  }
  const t = body?.error?.type
  const own = shape === 'anthropic' && (ERROR_TYPES as readonly unknown[]).includes(t)
  const type = own ? t as MessagesErrorType : typeForStatus(res.status)
  const m = body?.error?.message
  const account = res.status === 402 || body?.error?.details?.error_code === SPEND_CAP_CODE
    || ((type === 'invalid_request_error' || type === 'rate_limit_error') && typeof m === 'string' && ACCOUNT_LIMIT.test(m))
  if (res.status === 429 && account) {
    return { response: messagesError(400, 'invalid_request_error', ACCOUNT_LIMIT_MESSAGE), refused: true, shape, account, spendLimit: true, foreign }
  }
  let message = FIXED_MESSAGE[type]
  if (account) message = ACCOUNT_LIMIT_MESSAGE
  else if (type === 'invalid_request_error' && typeof m === 'string' && m.trim() !== '' && !ACCOUNT_STATE.test(m)) message = m.replace(/\s+/g, ' ').slice(0, PASSED_MESSAGE_MAX)
  return { response: messagesError(res.status, type, message, headers), refused: own || REFUSED_STATUSES.has(res.status), shape, account, spendLimit: false, foreign }
}

/** Request headers the model route forwards upstream (the Messages API's own, 8.1); `anthropic-beta` by value below. */
const MODEL_REQUEST_HEADERS = new Set(['anthropic-version', 'accept'])

/**
 * The `anthropic-beta` values the gate lets through: a beta can turn on billed behaviour the gate doesn't inspect, so an
 * unknown one is refused (400). Source of every value: the beta table in CLI 2.1.328's binary (read 2026-11-20).
 * Rechecked on CLI 2.1.354 (2026-12-21) against a local server: every beta its turns and helpers send is listed. Its
 * compaction call also sends `fallback-credit-2026-06-01`, refused here, and the CLI retries without it.
 * Allowed: behaviour, display and counting betas, and the features the gate prices or refuses by body field.
 * Left out (refused): fast mode (speed), the MCP connector, files, environments and the cloud runner (ccr), the advisor
 * tool, server-side fallback and fallback credit (another model's price), cache keep-alive and eviction, AFK and auto
 * mode classifiers, dangerous tool use, message threads, the system clear-at, resumption, program use-case ids,
 * results-only search, OAuth, server-side compaction (`compact-*`) and the CLI's internal `x-cc-internal-*` latches.
 */
export const ALLOWED_BETAS: ReadonlySet<string> = new Set([
  'claude-code-20250219', // the CLI identifies itself
  'interleaved-thinking-2025-05-14', // thinking between tool calls
  'context-1m-2025-08-07', // the 1M window (no premium on these models; the 650,000 bound applies)
  'context-management-2025-06-27', // clear_* edits only: compact_* edits are refused by body
  'structured-outputs-2025-12-15',
  'web-search-2025-03-05', // the web_search server tool, priced
  'advanced-tool-use-2025-11-20', // deferred tools; a tool_search server tool is still refused by body
  'tool-search-tool-2025-10-19',
  'effort-2025-11-24', // output_config.effort
  'per-turn-control-2026-07-01',
  'task-budgets-2026-03-13',
  'prompt-caching-scope-2026-01-05',
  'extended-cache-ttl-2025-04-11', // 1-hour cache writes, priced
  'redact-thinking-2026-02-12',
  'thinking-token-count-2026-05-13',
  'thinking-display-updates-2026-08-18',
  'thinking-binding-controls-2026-08-01',
  'token-counting-2024-11-01',
  'timing-2026-09-09',
  'mid-conversation-tool-changes-2026-07-01',
  'inline-tools-2026-09-15',
  'context-hint-2026-04-09',
  'claude-code-side-query-2026-09-29',
])

/** The forwarded headers, or the first `anthropic-beta` value the gate doesn't allow. */
export function modelRequestHeaders(incoming: Headers): Headers | { refusedBeta: string } {
  const out = new Headers()
  for (const [k, v] of incoming) if (MODEL_REQUEST_HEADERS.has(k.toLowerCase())) out.set(k, v)
  const beta = incoming.get('anthropic-beta')
  if (beta !== null) {
    const values = beta.split(',').map(b => b.trim()).filter(b => b !== '')
    const bad = values.find(b => !ALLOWED_BETAS.has(b))
    if (bad !== undefined) return { refusedBeta: bad }
    if (values.length > 0) out.set('anthropic-beta', values.join(','))
  }
  out.set('content-type', 'application/json')
  return out
}

/**
 * Response headers passed back (8.1): content type, request id, rate-limit and retry hints, and the
 * API's hint about which of the request's own thinking no longer fits its history (the CLI knows the header).
 */
const RESPONSE_HEADERS = new Set(['content-type', 'request-id', 'retry-after', 'retry-after-ms', 'x-should-retry', 'anthropic-thinking-prefix-mismatch'])
const RESPONSE_PREFIXES = ['anthropic-ratelimit-', 'anthropic-fast-']

export function responseHeaders(upstream: Headers): Headers {
  const out = new Headers()
  for (const [k, v] of upstream) {
    const name = k.toLowerCase()
    if (RESPONSE_HEADERS.has(name) || RESPONSE_PREFIXES.some(p => name.startsWith(p))) out.set(name, v)
  }
  return out
}

/**
 * A live token's call outside its grant (another chat's session, another turn): 403 `scope`, logged once as an
 * `egress_refused` line like a refused token's (P3 acceptance 6). The line names the route and the runner only: no
 * token, no chat, session or member id, no body.
 */
export function scopeRefused(route: EgressRoute, d: Pick<EgressDeps, 'log' | 'runner'>): Response {
  d.log({ event: 'egress_refused', route, why: 'scope', runner: d.runner })
  return jsonAnswer({ error: 'scope' }, 403)
}

/** A plain JSON answer for the non-model routes (`{ error }` on refusals, as the runner's adapters read them). */
export function jsonAnswer(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

/** The one capped body reader (db/handler-kit.ts), re-exported for the egress routes. */
export { readCapped } from '../db/handler-kit.ts'

export function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return undefined
  }
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data))
}
