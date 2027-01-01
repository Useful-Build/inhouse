// Shopify write provider (Stage 1 M2-C, N13; split per operation in M3-S1): the write-scoped Shopify app's config
// parser and the one Admin GraphQL transport every write operation shares (`ops/`). Never reads SHOPIFY_SHOP /
// SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET (the read app's credentials). Never retries a write. Returns `sent: 'no'`
// only when sure nothing executed; everything else is `sent: 'unknown'`. Never returns an upstream body, header, token,
// or secret.
// Docs read 2026-11-27 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/tagsAdd (id: ID!, tags: [String!]!; write_orders for an order)
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/tagsRemove (the same shape)
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/draftOrderCreate (input: DraftOrderInput!; write_draft_orders)
// - https://shopify.dev/docs/api/admin-graphql#rate-limits (`THROTTLED`; `extensions.cost.throttleStatus`)
// Stage 1 M3-S2, read 2026-11-27 (2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/inventoryAdjustQuantities (write_inventory; the
//   `@idempotent(key:)` directive is required since 2026-04)
// - https://shopify.dev/docs/api/admin-graphql/latest/input-objects/InventoryChangeInput (`changeFromQuantity` must be
//   passed; null skips the compare-and-swap)
// - https://shopify.dev/docs/apps/fulfillment/inventory-management-apps/quantities-states (the `reason` list)
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/refundCreate (the `orders` scope, i.e. write_orders for a
//   write; `@idempotent` required since 2026-04) and .../input-objects/RefundInput, RefundLineItemInput,
//   OrderTransactionInput, ShippingRefundInput, .../enums/RefundLineItemRestockType
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/Order (`suggestedRefund`, `currencyCode`,
//   `presentmentCurrencyCode`), .../objects/SuggestedRefund, .../objects/SuggestedOrderTransaction
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/Shop (`currencyCode`)
import type { HubErrorCode, WriteResult } from '../../../index/contract'
import { hubError } from '../../../index/errors'
import { ORDER_HISTORY_SCOPE } from '../documents'
import { readCapped, type ShopifyConfig, type Upstream } from '../signin/provider'

export const SHOPIFY_WRITE_API_VERSION = '2026-10'
export const SHOPIFY_WRITE_ACCOUNT = 'shopify:store' as const
export const SHOPIFY_WRITE_SIGNIN_ACCOUNT = 'shopify:store:write' as const
/** Every scope the write app's grant must hold; each operation names the one it needs (`ops/`). */
export const SHOPIFY_WRITE_SCOPES = ['write_orders', 'write_draft_orders', 'write_inventory'] as const
/**
 * Write scopes the grant may hold, never must: a store connected before one existed keeps every operation it had, and
 * only an operation that needs the missing one is refused (core.ts `#acquire`). A new operation's scope goes here.
 */
export const SHOPIFY_WRITE_OPTIONAL_SCOPES = ['write_products', 'write_merchant_managed_fulfillment_orders', 'write_third_party_fulfillment_orders', 'write_returns', 'write_discounts'] as const
/**
 * The optional scopes' own reads, for a store that granted only those (`read_products` is a card scope, card-facts.ts),
 * and `read_all_orders`: despite its name it also lets `write_orders` change orders older than 60 days
 * (https://shopify.dev/docs/api/usage/access-scopes#orders-permissions, read 2026-12-31).
 */
export const SHOPIFY_WRITE_OPTIONAL_READS = ['read_merchant_managed_fulfillment_orders', 'read_third_party_fulfillment_orders', 'read_returns', 'read_discounts', ORDER_HISTORY_SCOPE] as const
export type ShopifyWriteScope = (typeof SHOPIFY_WRITE_SCOPES)[number] | (typeof SHOPIFY_WRITE_OPTIONAL_SCOPES)[number]

/**
 * Whether a grant allows `scope`. A write scope includes its read, and Shopify then lists only the write
 * (https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant, read
 * 2026-12-22), so a read is looked for under both names.
 */
export const holdsScope = (granted: readonly string[], scope: string): boolean =>
  granted.includes(scope) || (scope.startsWith('read_') && granted.includes(`write_${scope.slice('read_'.length)}`))

/** Whether the grant reaches orders older than 60 days. Without it Shopify answers for one as if it didn't exist. */
export const reachesOldOrders = (granted: readonly string[]): boolean => granted.includes(ORDER_HISTORY_SCOPE)

export const WRITE_TIMEOUT_MS = 15_000
export const WRITE_MAX_BODY_BYTES = 64 * 1024
/** The longest wait a throttled answer may name (the contract's bound: a day). */
const RETRY_AFTER_MAX_MS = 86_400_000

const SHOP = /^[a-z0-9][a-z0-9-]{0,59}$/

/**
 * Write app credentials ONLY (`SHOPIFY_WRITE_SHOP`, `SHOPIFY_WRITE_CLIENT_ID`, `SHOPIFY_WRITE_CLIENT_SECRET`).
 * Never falls back to the read app's `SHOPIFY_*` variables.
 */
export function parseShopifyWriteConfig(env: {
  SHOPIFY_WRITE_SHOP?: string
  SHOPIFY_WRITE_CLIENT_ID?: string
  SHOPIFY_WRITE_CLIENT_SECRET?: string
}): ShopifyConfig | null {
  const shop = env.SHOPIFY_WRITE_SHOP
  const clientId = env.SHOPIFY_WRITE_CLIENT_ID
  const clientSecret = env.SHOPIFY_WRITE_CLIENT_SECRET
  if (typeof shop !== 'string' || !SHOP.test(shop)) return null
  if (typeof clientId !== 'string' || clientId.length === 0) return null
  if (typeof clientSecret !== 'string' || clientSecret.length === 0) return null
  return { shop, clientId, clientSecret }
}

export const writeErr = (code: HubErrorCode, sent: 'no' | 'unknown', detail?: string, retryAfterMs?: number): WriteResult => ({
  ok: false,
  error: hubError(code, detail, retryAfterMs),
  sent,
})

/**
 * Runs `fn` under a deadline: at `ms` the signal aborts and the answer is `onDeadline()`, even when the upstream ignores
 * the signal (a race, not only an abort), so a hung write never holds the caller past the deadline.
 */
async function withDeadline<T>(ms: number, onDeadline: () => T, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<T>(resolve => {
    timer = setTimeout(() => {
      controller.abort(new DOMException('upstream deadline', 'TimeoutError'))
      resolve(onDeadline())
    }, ms)
  })
  try {
    return await Promise.race([fn(controller.signal), deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** Definite pre-execution GraphQL error codes where Shopify rejected the request before mutating. */
const DEFINITE_GQL_REFUSALS = new Set(['ACCESS_DENIED', 'BAD_REQUEST', 'INVALID', 'GRAPHQL_VALIDATION_FAILED', 'GRAPHQL_PARSE_FAILED'])

/**
 * Of those, the codes by which Shopify refuses what was asked. A missing permission isn't one, and neither is a document
 * that doesn't parse or validate: that is our own broken query, and says nothing of the order.
 */
const QUERY_REFUSALS = new Set(['BAD_REQUEST', 'INVALID'])

const PATHS_MAX = 3
const PATH_MAX_CHARS = 120
/**
 * Where in our own document Shopify's errors point ("order.suggestedRefund"), for the log. A part is kept only when it's
 * a name this document's text holds or a small list index; anything else reads `_`, so no id or value can ride in on one.
 */
function errorPaths(query: string, errors: readonly { path?: unknown }[]): string[] {
  const names = new Set(query.match(/[A-Za-z_][A-Za-z0-9_]*/g))
  const part = (p: unknown) => ((typeof p === 'string' && names.has(p)) || (typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < 1000) ? String(p) : '_')
  const paths = errors.flatMap(e => (Array.isArray(e?.path) && e.path.length > 0 ? [e.path.map(part).join('.').slice(0, PATH_MAX_CHARS)] : []))
  return [...new Set(paths)].slice(0, PATHS_MAX)
}

/** One mutation document: its text and its variables (built by an operation in `ops/`, never from upstream text). */
export type MutationDoc = { query: string; variables: Record<string, unknown>; optionalRoot?: never }

/**
 * A document that changes nothing. `optionalRoot` is a root field the operation can do without (it only adds words, or its
 * absence is read as a reason to refuse): an error inside it fails nothing else, and its value never counts as something that ran. Only a query's text may name one, and
 * `MutationDoc` can't: a mutation's root left out of that count could read as `sent: 'no'` after it ran.
 */
export type LookupDoc = MutationDoc | { query: `query ${string}`; variables: Record<string, unknown>; optionalRoot: string }

/**
 * The transport's answer: the response's `data` object (the operation reads it), or a finished WriteResult and the detail
 * it was made with (`why`). `refusedQuery`: Shopify refused what was asked (`QUERY_REFUSALS`), even beside part of its data.
 * Only for a lookup, where nothing can have gone out: a mutation goes by `result` alone. `paths`: where its errors point.
 */
export type MutationAnswer = { ok: true; data: Record<string, unknown> } | { ok: false; result: WriteResult; why?: string; refusedQuery?: boolean; paths?: string[] }

/**
 * A throttled answer's wait, from Shopify's cost extension: the points the request asked for beyond what's available now,
 * at the bucket's restore rate. Undefined when the extension is absent or doesn't add up (the batch then waits its
 * default, `THROTTLE_WAIT_MS`).
 */
export function throttleWaitMs(extensions: unknown): number | undefined {
  if (typeof extensions !== 'object' || extensions === null) return undefined
  const cost = (extensions as { cost?: unknown }).cost
  if (typeof cost !== 'object' || cost === null) return undefined
  const requested = (cost as { requestedQueryCost?: unknown }).requestedQueryCost
  const status = (cost as { throttleStatus?: unknown }).throttleStatus
  if (typeof status !== 'object' || status === null) return undefined
  const available = (status as { currentlyAvailable?: unknown }).currentlyAvailable
  const rate = (status as { restoreRate?: unknown }).restoreRate
  if (typeof requested !== 'number' || typeof available !== 'number' || typeof rate !== 'number') return undefined
  if (!Number.isFinite(requested) || !Number.isFinite(available) || !Number.isFinite(rate) || rate <= 0 || requested < 0) return undefined
  const ms = Math.ceil((Math.max(0, requested - available) / rate) * 1000)
  return Math.min(ms, RETRY_AFTER_MAX_MS)
}

/**
 * Sends one mutation document to the write shop's Admin GraphQL endpoint. Never retries. The transport's own failures
 * (status, version, size, JSON, top-level errors) are finished here; a 200 with a `data` object goes back for the
 * operation to read. A top-level error answer is `sent: 'no'` only when no root field but `optionalRoot` has a value
 * (Shopify ran none of it) and every error carries a known pre-execution code.
 */
export function postMutation(
  upstream: Upstream,
  config: ShopifyConfig,
  token: string,
  doc: LookupDoc,
  timeoutMs: number = WRITE_TIMEOUT_MS,
): Promise<MutationAnswer> {
  return withDeadline(
    timeoutMs,
    () => fail('upstream_unavailable', 'unknown', 'deadline'),
    signal => post(upstream, config, token, doc, signal),
  )
}

const fail = (code: HubErrorCode, sent: 'no' | 'unknown', detail?: string, retryAfterMs?: number): MutationAnswer => ({
  ok: false,
  result: writeErr(code, sent, detail, retryAfterMs),
  why: detail,
})

async function post(upstream: Upstream, config: ShopifyConfig, token: string, doc: LookupDoc, signal: AbortSignal): Promise<MutationAnswer> {
  let res: Response
  try {
    res = await upstream(
      new Request(`https://${config.shop}.myshopify.com/admin/api/${SHOPIFY_WRITE_API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query: doc.query, variables: doc.variables }),
        redirect: 'manual',
        signal,
      }),
    )
  } catch {
    return fail('upstream_unavailable', 'unknown', 'network')
  }

  if (res.status === 401) {
    await res.body?.cancel().catch(() => {})
    return fail('credentials_rejected', 'no')
  }
  if (res.status === 429) {
    const ra = Number(res.headers.get('Retry-After'))
    await res.body?.cancel().catch(() => {})
    return fail('rate_limited', 'no', undefined, Number.isFinite(ra) && ra > 0 ? Math.min(Math.ceil(ra * 1000), RETRY_AFTER_MAX_MS) : undefined)
  }
  if (res.status >= 500 || res.status < 200 || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {})
    return fail('upstream_unavailable', 'unknown', 'http_status')
  }
  if (res.status >= 400) {
    await res.body?.cancel().catch(() => {})
    return fail('upstream_rejected', 'no')
  }

  const served = res.headers.get('X-Shopify-API-Version')
  if (served !== null && served !== SHOPIFY_WRITE_API_VERSION) {
    await res.body?.cancel().catch(() => {})
    return fail('upstream_version_mismatch', 'unknown')
  }

  const contentLength = Number(res.headers.get('Content-Length'))
  if (Number.isFinite(contentLength) && contentLength > WRITE_MAX_BODY_BYTES) {
    await res.body?.cancel().catch(() => {})
    return fail('result_too_large', 'unknown')
  }

  const capped = await readCapped(res, WRITE_MAX_BODY_BYTES)
  if (!capped.ok) return fail(capped.reason === 'too_large' ? 'result_too_large' : 'upstream_unavailable', 'unknown', 'body')

  let json: unknown
  try {
    json = JSON.parse(capped.text)
  } catch {
    return fail('upstream_unavailable', 'unknown', 'body')
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return fail('upstream_unavailable', 'unknown', 'body')

  const body = json as { data?: unknown; errors?: unknown; extensions?: unknown }
  const errors = (Array.isArray(body.errors) ? body.errors as { path?: unknown; extensions?: { code?: unknown } }[] : [])
    .filter(e => doc.optionalRoot === undefined || !Array.isArray(e?.path) || e.path[0] !== doc.optionalRoot)
  if (errors.length > 0) {
    const codes = errors
      .map(e => (typeof e?.extensions?.code === 'string' ? e.extensions.code : null))
      .filter((c): c is string => c !== null && /^[A-Z_]{1,64}$/.test(c))
    // A partial result (errors next to any root field's value) means part of the document may have run: never
    // `sent: 'no'` then.
    const noMutationResult = body.data === undefined || body.data === null
      || (typeof body.data === 'object' && !Array.isArray(body.data) && Object.entries(body.data as Record<string, unknown>).every(([root, v]) => v == null || root === doc.optionalRoot))
    // A definite `'no'` needs every error to carry a known code: an uncoded error beside one could be anything.
    const allCoded = codes.length === errors.length
    if (codes.includes('THROTTLED')) {
      const none = noMutationResult && allCoded && codes.every(c => c === 'THROTTLED')
      return fail('rate_limited', none ? 'no' : 'unknown', undefined, none ? throttleWaitMs(body.extensions) : undefined)
    }
    const named = [...new Set(codes)].slice(0, 10)
    const seen = { refusedQuery: allCoded && codes.every(c => QUERY_REFUSALS.has(c)), paths: errorPaths(doc.query, errors) }
    if (noMutationResult && allCoded && codes.every(c => DEFINITE_GQL_REFUSALS.has(c))) return { ...fail('upstream_rejected', 'no', named.join(',')), ...seen }
    return { ...fail('upstream_unavailable', 'unknown', [...named, ...(allCoded ? [] : ['uncoded'])].join(',')), ...seen }
  }

  if (typeof body.data !== 'object' || body.data === null || Array.isArray(body.data)) return fail('upstream_unavailable', 'unknown', 'no_data')
  return { ok: true, data: body.data as Record<string, unknown> }
}
