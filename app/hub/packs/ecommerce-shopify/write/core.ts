// The Shopify write SignIn state machine (Stage 1 M2-C, N13, P6 W5; every operation in `ops/` since M3-S1): holds the write-scoped Shopify app's access token
// in its own SignIn Durable Object, sealed under the hub's KeyRing with AAD `shopify:store:write` (distinct from the
// read app's `shopify:store`). Never reads or falls back to the read app's credentials or token.
//
// Pure over injected store, clock, upstream, keyring, and config so the Node test project tests every branch and race.
import type { AccountStatus, CardFacts, CardFactsRequest, HubErrorCode, HubResult, WriteResult } from '../../../index/contract'
import { err, hubError, lookupError } from '../../../index/errors'
import { open, sameEnvelope, seal, type Envelope } from '../../../crypto/envelope'
import type { KeyRing, KeyRingResult } from '../../../crypto/keyring'
import { log } from '../../../index/log'
import { checkGrantedScopes, describeScopeMismatch } from '../../../scope/scopes'
import { sha256Hex } from '../../../connections/hash'
import { EXPIRY_MARGIN_MS, type SyncStore } from '../../../signin/core-shared'
import { requestGrant, type ShopifyConfig, type Upstream } from '../signin/provider'
import { ordersDoc, readOrders, readVariants, SHOPIFY_WRITE_CARD_SCOPES, variantsDoc } from './card-facts'
import { discountDoc, discountFacts, DISCOUNTS_WRITE_SCOPE } from './ops/discount'
import { isShopifyWriteKey, SHOPIFY_WRITE_OPS } from './ops/index'
import type { MutationStep } from './ops/types'
import { isKnownCurrency } from './ops/money'
import { ORDER_OUT_OF_REACH } from './ops/types'
import { refundFacts, refundLookup, refundRefused, refusedRefundFacts } from './ops/refund-create'
import { holdsScope, postMutation, reachesOldOrders, type LookupDoc, type MutationAnswer, SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_OPTIONAL_READS, SHOPIFY_WRITE_OPTIONAL_SCOPES, SHOPIFY_WRITE_SCOPES, SHOPIFY_WRITE_SIGNIN_ACCOUNT, writeErr, type ShopifyWriteScope } from './provider'

/** One Shopify write as the gateway hands it over (`WriteRequest`'s operation, account, expectation and arguments). */
export type ShopifyWriteInput = {
  operation: string
  accountId: string
  expect: { connectedAtMs: number; shop?: string }
  args: unknown
  /** Stage 1 M3-S2: `WriteRequest.idempotencyKey`, required by an operation whose mutation takes one (`ops/`). */
  idempotencyKey?: string
}

export type WriteTokenRecord = {
  v: 1
  token: Envelope | null
  obtainedAtMs: number | null
  expiresAtMs: number | null
  scopes: string[]
  /** The store that granted it. Absent on a record saved before it was kept. */
  shop?: string
}

export type ShopifyWriteDeps = {
  store: SyncStore
  now: () => number
  upstream: () => Promise<Upstream>
  keyring: () => Promise<KeyRingResult>
  config: () => ShopifyConfig | null
  /** Reads the brand's Shopify account status (paused, disconnected, connectedAtMs) from the account SignIn DO. */
  accountStatus: (accountId: string) => Promise<HubResult<AccountStatus>>
  /** The write's deadline; tests shorten it. Defaults to `WRITE_TIMEOUT_MS`. */
  writeTimeoutMs?: number
  /**
   * Waits between the reads that settle an accepted send (`SETTLE_WAITS_MS`) or follow an unclear one of a queued change
   * (`READ_BACK_WAITS_MS`); tests don't wait.
   */
  wait: (ms: number) => Promise<void>
}

/** The waits before each read of a send Shopify finishes later: 15 seconds in all, then the answer is `unknown`. With its
 * lookup and send, a call stays within the outbox's own wait (server/outbox/timing.ts `hubTimeoutMs`). */
export const SETTLE_WAITS_MS = [1000, 2000, 3000, 4000, 5000] as const
const SETTLE_READ_TIMEOUT_MS = 5000

const WRITE_RECORD_KEY = 'write_record'
const CURRENCY_KEY = 'shop_currency'
/** How long a read currency is kept before it's read again (Stage 1 M3-S2). A shop rarely changes its currency. */
export const CURRENCY_MAX_AGE_MS = 24 * 3600_000
const CURRENCY_FAILED_KEY = 'shop_currency_failed'
/**
 * How long a failed currency read (no token, a throttle, a timeout, an odd answer) is remembered for the credentials it
 * was tried with. Every account list asks for the currency, so without it a failing write app costs a token request and
 * a query, each up to the write deadline, on every turn's prompt. A new token, or other credentials, forget it at once.
 */
export const CURRENCY_RETRY_AFTER_MS = 5 * 60_000

/**
 * The wait before each read that follows an unclear send of a change Shopify only queues (an operation's `readBack`).
 * Shopify names no interval for a job; these give one about seven seconds, well inside the product's wait for the hub,
 * and what hasn't shown by then is left for a person to check.
 */
export const READ_BACK_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000]

const SCOPES_ASKED_KEY = 'scopes_asked'
/**
 * How long a grant that lacks a permission an operation needs is believed before the store is asked again: its owner may
 * have added it in Shopify since, which nothing tells the hub.
 */
export const SCOPES_ASK_AGAIN_MS = 5 * 60_000

/** The write store's currency as last read (`shop.currencyCode`), for the store it was read from. */
type CurrencyRecord = { v: 1; shop: string; code: string; readAtMs: number }
/** The last failed read, for the credentials it was tried with (`credentialTag`). */
type CurrencyFailure = { v: 2; cred: string; atMs: number }

/**
 * The write app's credentials as a tag: SHA-256 of the store, client id and secret, so the secret itself is never
 * stored. A failed read is remembered only while the credentials are the ones it was tried with.
 */
const credentialTag = (c: ShopifyConfig): Promise<string> => sha256Hex(`${c.shop}\n${c.clientId}\n${c.clientSecret}`)

const SHOP_CURRENCY_QUERY = `query ShopCurrency {
  shop {
    currencyCode
  }
}`

/** Validates the brand's Shopify account state against `expect.connectedAtMs`. Returns a refusal WriteResult or null. */
export function checkShopifyAccountState(status: HubResult<AccountStatus>, expectedConnectedAtMs: number): WriteResult | null {
  if (!status.ok) return { ok: false, error: status.error, sent: 'no' }
  const s = status.value
  if (s.paused) return writeErr('paused', 'no')
  if (s.state === 'disconnected') return writeErr('not_configured', 'no', 'disconnected')
  if (s.state === 'failed') return writeErr('credentials_rejected', 'no')
  if (s.connectedAt === null || s.connectedAt.ms !== expectedConnectedAtMs) {
    return writeErr('connect_stale', 'no', 'connectedAtMs')
  }
  return null
}


/** Which of our own fields Shopify refused in a lookup, one line for each; a refusal that names none is still one line. */
function logRefusedPaths(tool: string, answer: MutationAnswer): void {
  if (answer.ok) return
  const line = { accountId: SHOPIFY_WRITE_ACCOUNT, tool, step: answer.why }
  const paths = answer.paths ?? []
  for (const path of paths) log('hub_lookup_refused', { ...line, path })
  if (answer.refusedQuery && paths.length === 0) log('hub_lookup_refused', line)
}

/** A grant from another store than the configured one says nothing of this one. */
const grantedElsewhere = (r: WriteTokenRecord, config: ShopifyConfig): boolean => r.shop !== undefined && r.shop !== config.shop

export class ShopifyWriteCore {
  readonly #d: ShopifyWriteDeps
  #inflight: Promise<{ ok: true } | { ok: false; code: HubErrorCode; detail?: string }> | null = null
  /** Tokens saved so far (`#write`): a currency read that fails remembers it only while no newer token was saved. */
  #tokensSaved = 0

  constructor(deps: ShopifyWriteDeps) {
    this.#d = deps
  }

  #read(): WriteTokenRecord | undefined {
    return this.#d.store.get<WriteTokenRecord>(WRITE_RECORD_KEY)
  }

  #write(r: WriteTokenRecord): void {
    this.#d.store.put(WRITE_RECORD_KEY, r)
    this.#tokensSaved++
    // A new token: a currency read that failed before it (no token, a refused grant) is tried again at once.
    this.#d.store.delete(CURRENCY_FAILED_KEY)
  }

  #grant(ring: KeyRing, config: ShopifyConfig, upstream: Upstream): Promise<{ ok: true } | { ok: false; code: HubErrorCode; detail?: string }> {
    if (this.#inflight) return this.#inflight
    const p = this.#doGrant(ring, config, upstream).finally(() => {
      if (this.#inflight === p) this.#inflight = null
    })
    this.#inflight = p
    return p
  }

  async #doGrant(ring: KeyRing, config: ShopifyConfig, upstream: Upstream): Promise<{ ok: true } | { ok: false; code: HubErrorCode; detail?: string }> {
    const grant = await requestGrant(upstream, config, this.#d.now)
    if (!grant.ok) return { ok: false, code: grant.code }
    // The card's read scopes and the optional scopes are allowed beside the required ones; anything else fails the grant.
    const check = checkGrantedScopes(grant.scope, {
      read: [...SHOPIFY_WRITE_SCOPES, ...SHOPIFY_WRITE_CARD_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_READS],
      required: SHOPIFY_WRITE_SCOPES,
    })
    if (!check.ok) return { ok: false, code: 'scope_mismatch', detail: describeScopeMismatch(check) }
    const token = await seal(ring, SHOPIFY_WRITE_SIGNIN_ACCOUNT, 'token', grant.accessToken)
    this.#write({
      v: 1,
      token,
      obtainedAtMs: grant.startMs,
      expiresAtMs: grant.expiresAtMs,
      scopes: check.scopes,
      shop: config.shop,
    })
    log('signin_grant', { accountId: SHOPIFY_WRITE_SIGNIN_ACCOUNT, code: 'ok', kid: token.kid, state: 'active' })
    return { ok: true }
  }

  /**
   * The write token, granted when there's none, it's near expiry, or the stored grant's scopes don't hold all of `need`:
   * a token granted before an operation's scope was added would otherwise refuse that operation (`scope_mismatch`) until
   * it expired. Any one of `need` is enough to run. A new grant always holds the required scopes (`#doGrant`), so when it
   * still has none of `need`, the store hasn't granted that optional one: refused by its name, and the next call asks again,
   * so a permission added since counts at once.
   */
  async #acquire(
    ring: KeyRing,
    config: ShopifyConfig,
    upstream: Upstream,
    need: readonly ShopifyWriteScope[],
  ): Promise<{ ok: true; token: string; envelope: Envelope; scopes: string[] } | { ok: false; code: HubErrorCode; detail?: string; saved?: number }> {
    // `#tokensSaved` as this call's own grant left it: a failure after it is this call's, not another caller's new token.
    let saved: number | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = this.#read()
      // The second look follows a new grant: nothing more to ask Shopify for, so what it gave is what there is.
      const covers = r !== undefined && (attempt > 0 || need.every(s => r.scopes.includes(s)))
      if (r?.token && covers && !grantedElsewhere(r, config) && r.expiresAtMs !== null && this.#d.now() < r.expiresAtMs - EXPIRY_MARGIN_MS) {
        const opened = await open(ring, SHOPIFY_WRITE_SIGNIN_ACCOUNT, 'token', r.token)
        if (opened.ok && this.#d.now() < r.expiresAtMs - EXPIRY_MARGIN_MS) {
          return { ok: true, token: opened.plaintext, envelope: r.token, scopes: [...r.scopes] }
        }
      }
      const g = await this.#grant(ring, config, upstream)
      if (!g.ok) return { ...g, saved }
      saved = this.#tokensSaved
      const granted = this.#read()
      if (need.length > 0 && granted !== undefined && !need.some(s => granted.scopes.includes(s))) return { ok: false, code: 'scope_mismatch', detail: `missing ${need[0]}` }
    }
    return { ok: false, code: 'upstream_unavailable', saved }
  }

  /**
   * Re-checks config, the approved store, the operation's scope and the account status right before an upstream request,
   * after every awaited step. Null when the request may go.
   */
  async #recheck(req: ShopifyWriteInput, need: readonly ShopifyWriteScope[], scopes: readonly string[]): Promise<WriteResult | null> {
    const configNow = this.#d.config()
    if (!configNow) return writeErr('not_configured', 'no', 'shopify_write')
    if (configNow.shop !== req.expect.shop) return writeErr('connect_stale', 'no', 'shop')
    if (!need.some(s => scopes.includes(s))) return writeErr('scope_mismatch', 'no', `missing ${need[0]}`)
    return checkShopifyAccountState(await this.#d.accountStatus(req.accountId), req.expect.connectedAtMs)
  }

  /**
   * Runs one Shopify write operation (`ops/`). Checks the operation, its arguments and idempotency key, config, the
   * approved store and account status (paused, connectedAtMs), acquires a write token whose grant covers the operation's
   * scope, then re-checks config, the store, the scope and the account status after every awaited step right before each
   * upstream request. An operation with a lookup (a refund) sends that one query first: any way it fails is `sent: 'no'`
   * (a query changes nothing), and its answer may refuse the write. Then one mutation document, once, with no retry; after
   * a lookup Shopify refused, one more query may take its place, to say why (`refused`), and no mutation is sent. An operation
   * Shopify finishes later (`settle`) is done only once a read after the send shows it. A send with no clear answer is
   * settled by reading: once where the operation has a `confirm`, a few times where it has a `readBack` (a cancel, which
   * Shopify only queues).
   */
  async run(req: ShopifyWriteInput): Promise<WriteResult> {
    if (!isShopifyWriteKey(req.operation)) return writeErr('unknown_tool', 'no')
    const op = SHOPIFY_WRITE_OPS[req.operation]
    if (req.accountId !== SHOPIFY_WRITE_ACCOUNT) return writeErr('invalid_args', 'no', 'accountId')
    // Stage 1 M2-G: the store the action was approved for. Required: a write never goes to a store nobody named.
    if (req.expect.shop === undefined) return writeErr('invalid_args', 'no', 'expect.shop')
    const prepared = op.prepare(req.args, req.idempotencyKey)
    if (!prepared.ok) return writeErr('invalid_args', 'no', prepared.path)

    const config = this.#d.config()
    if (!config) return writeErr('not_configured', 'no', 'shopify_write')
    // The write app points at another store than the one approved (a store change with no request since): refused.
    if (config.shop !== req.expect.shop) return writeErr('connect_stale', 'no', 'shop')

    // Pre-check account state before spending a token grant.
    const before = checkShopifyAccountState(await this.#d.accountStatus(req.accountId), req.expect.connectedAtMs)
    if (before) return before

    const ring = await this.#d.keyring()
    if (!ring.ok) return writeErr('key_unavailable', 'no')
    const upstream = await this.#d.upstream()

    const acquired = await this.#acquire(ring.ring, config, upstream, op.scopes)
    if (!acquired.ok) return writeErr(acquired.code, 'no', acquired.detail)

    let lookupData: Record<string, unknown> | null = null
    if (prepared.call.lookup) {
      const beforeLookup = await this.#recheck(req, op.scopes, acquired.scopes)
      if (beforeLookup) return beforeLookup
      const looked = await postMutation(upstream, this.#d.config() ?? config, acquired.token, prepared.call.lookup, this.#d.writeTimeoutMs)
      if (!looked.ok) {
        this.#afterRefusal(looked.result, acquired.envelope)
        // A query changes nothing: whatever its answer, the write didn't happen.
        if (looked.result.ok) return writeErr('internal', 'no')
        logRefusedPaths(req.operation, looked)
        const error = lookupError(looked.result.error.code, looked.why, looked.result.error.retryAfterMs)
        const refused = prepared.call.refused
        if (!looked.refusedQuery || refused === undefined) return { ok: false, error, sent: 'no' }
        const blocked = await this.#recheck(req, op.scopes, acquired.scopes)
        const seen = blocked ? null : await postMutation(upstream, this.#d.config() ?? config, acquired.token, refused.doc, this.#d.writeTimeoutMs)
        // The step stays, so the log still names what Shopify answered.
        return { ok: false, error: { ...error, ...hubError('upstream_rejected', refused.why(seen?.ok ? seen.data : null)) }, sent: 'no' }
      }
      lookupData = looked.data
    }
    const step = prepared.call.mutation(lookupData, acquired.scopes, this.#d.now())
    if (!step.ok) {
      this.#afterRefusal(step.result, acquired.envelope)
      return step.result
    }

    // Re-check config, scopes, and account state right before the upstream write request (after every awaited step).
    const rightBeforeSend = await this.#recheck(req, op.scopes, acquired.scopes)
    if (rightBeforeSend) return rightBeforeSend
    const configNow = this.#d.config()
    if (!configNow) return writeErr('not_configured', 'no', 'shopify_write')

    const answer = await postMutation(upstream, configNow, acquired.token, step.doc, this.#d.writeTimeoutMs)
    const outcome = answer.ok ? step.read(answer.data) : answer.result
    this.#afterRefusal(outcome, acquired.envelope)
    if (answer.ok && outcome.ok && step.settle !== undefined) {
      const later = step.settle(answer.data)
      for (const ms of SETTLE_WAITS_MS) {
        await this.#d.wait(ms)
        // The send is out: from here every way of not knowing is `unknown`, and nothing is sent again.
        if (await this.#recheck(req, op.scopes, acquired.scopes)) return writeErr('upstream_unavailable', 'unknown', 'unfinished')
        const seen = await postMutation(upstream, this.#d.config() ?? config, acquired.token, later.doc, SETTLE_READ_TIMEOUT_MS)
        if (seen.ok && later.done(seen.data)) return outcome
      }
      return writeErr('upstream_unavailable', 'unknown', 'unfinished')
    }
    if (outcome.ok || outcome.sent !== 'unknown') return outcome
    if (step.readBack) return (await this.#readBack(req, op.scopes, acquired, upstream, step.readBack)) ?? outcome
    // The send is out and is never sent again: whatever stops the read leaves the answer as it was.
    if (step.confirm === undefined || (await this.#recheck(req, op.scopes, acquired.scopes))) return outcome
    const seen = await postMutation(upstream, configNow, acquired.token, step.confirm.doc, this.#d.writeTimeoutMs)
    const ref = seen.ok ? step.confirm.done(seen.data, this.#d.now()) : null
    return ref === null ? outcome : { ok: true, value: { ref } }
  }

  /**
   * After an unclear send of a change Shopify only queues: reads what it was to change, a few times, and answers the
   * finished write once it shows. Null when it never does, a read fails or the store may no longer be contacted: the send
   * then stays unclear. Queries only, so the mutation is never sent again.
   */
  async #readBack(
    req: ShopifyWriteInput,
    need: readonly ShopifyWriteScope[],
    acquired: { token: string; envelope: Envelope; scopes: string[] },
    upstream: Upstream,
    readBack: NonNullable<Extract<MutationStep, { ok: true }>['readBack']>,
  ): Promise<WriteResult | null> {
    for (const ms of READ_BACK_WAITS_MS) {
      await this.#d.wait(ms)
      if (await this.#recheck(req, need, acquired.scopes)) return null
      const config = this.#d.config()
      if (!config) return null
      const back = await postMutation(upstream, config, acquired.token, readBack.doc, this.#d.writeTimeoutMs)
      if (!back.ok) {
        this.#afterRefusal(back.result, acquired.envelope)
        return null
      }
      const settled = readBack.settled(back.data)
      if (settled) return settled
    }
    return null
  }

  /**
   * Stage 1 M3-S2 (N21): the write store's currency (`shop.currencyCode`), for the connect/status answer the product copies
   * into `connector_accounts`. Read with the write token at most once a day per store and kept; null when there's no
   * config, no token or no readable answer (the product then refuses every refund). A paused or disconnected store is never
   * contacted: a kept currency still answers, else null. One query, no retry, and a failed read is remembered for `CURRENCY_RETRY_AFTER_MS` (for those credentials, until a new token), so a failing store isn't asked
   * again by every caller.
   */
  async currency(): Promise<string | null> {
    const config = this.#d.config()
    if (!config) return null
    const kept = this.#d.store.get<CurrencyRecord>(CURRENCY_KEY)
    if (kept?.shop === config.shop && this.#d.now() - kept.readAtMs < CURRENCY_MAX_AGE_MS) return kept.code
    const cred = await credentialTag(config)
    const failed = this.#d.store.get<CurrencyFailure>(CURRENCY_FAILED_KEY)
    const since = failed === undefined ? -1 : this.#d.now() - failed.atMs
    if (failed?.v === 2 && failed.cred === cred && since >= 0 && since < CURRENCY_RETRY_AFTER_MS) return null
    // The token the read goes with: none yet, then the one `#acquire` gives (granted for this read or not).
    let saved = this.#tokensSaved
    const unread = (): null => {
      // A token saved since (another caller's grant) is a new token: this read's failure doesn't pause its reads.
      if (this.#tokensSaved !== saved) return null
      // Only a pause for the next caller: a storage failure here is logged and never takes the place of the read's own
      // outcome (a thrown read still raises its own error).
      try {
        this.#d.store.put(CURRENCY_FAILED_KEY, { v: 2, cred, atMs: this.#d.now() } satisfies CurrencyFailure)
      } catch {
        log('hub_internal', { code: 'shop_currency_pause_unsaved' })
      }
      return null
    }
    try {
      // Not a failed read, so nothing is remembered: the store is asked at once when it is back.
      if (!(await this.#mayContact())) return null
      const ring = await this.#d.keyring()
      if (!ring.ok) return unread()
      const upstream = await this.#d.upstream()
      const acquired = await this.#acquire(ring.ring, config, upstream, [])
      if (!acquired.ok) {
        saved = acquired.saved ?? saved
        return unread()
      }
      saved = this.#tokensSaved
      const answer = await postMutation(upstream, config, acquired.token, { query: SHOP_CURRENCY_QUERY, variables: {} }, this.#d.writeTimeoutMs)
      if (!answer.ok) {
        if (answer.result.ok === false && answer.result.error.code === 'credentials_rejected') this.#dropRejected(acquired.envelope)
        log('hub_internal', { code: 'shop_currency_unread' })
        return unread()
      }
      const shop = answer.data.shop
      const code = typeof shop === 'object' && shop !== null ? (shop as { currencyCode?: unknown }).currencyCode : undefined
      if (typeof code !== 'string' || !isKnownCurrency(code)) {
        log('hub_internal', { code: 'shop_currency_unread' })
        return unread()
      }
      // The store may have changed while the query was out: keep only an answer for the store configured now.
      if (this.#d.config()?.shop !== config.shop) return null
      this.#d.store.put(CURRENCY_KEY, { v: 1, shop: config.shop, code, readAtMs: this.#d.now() } satisfies CurrencyRecord)
      return code
    } catch (err) {
      // A throw is a failed read too: remembered, then raised to the caller as before.
      unread()
      throw err
    }
  }

  /**
   * The permissions the store has given the write app, from its newest grant, for the connect/status answer; null when
   * there's no config or no grant from this store yet. It never waits for Shopify: when an operation has
   * none of the permissions that let it run, or Shopify refused one the grant lists, a new grant is asked for behind the answer, at most once per
   * `SCOPES_ASK_AGAIN_MS`, and a later call reads it. When Shopify gives none, the last one's stand.
   */
  grantedScopes(): string[] | null {
    const config = this.#d.config()
    const r = this.#read()
    if (!config || !r) return null
    const now = this.#d.now()
    const elsewhere = grantedElsewhere(r, config)
    const lacking = Object.values(SHOPIFY_WRITE_OPS).some(op => !op.scopes.some(s => r.scopes.includes(s)))
    // Another store's grant time says nothing of when this one was last asked.
    const asked = Math.max(elsewhere ? 0 : (r.obtainedAtMs ?? 0), this.#d.store.get<number>(SCOPES_ASKED_KEY) ?? 0)
    if ((elsewhere || lacking || r.token === null) && now - asked >= SCOPES_ASK_AGAIN_MS) {
      this.#d.store.put(SCOPES_ASKED_KEY, now)
      this.#renew(config).catch(() => log('hub_internal', { code: 'write_scopes_unrenewed' }))
    }
    return elsewhere ? null : [...r.scopes]
  }

  /** False for a paused or disconnected store (no one can send it a write then), or one whose state can't be read. */
  async #mayContact(): Promise<boolean> {
    const status = await this.#d.accountStatus(SHOPIFY_WRITE_ACCOUNT)
    return status.ok && !status.value.paused && status.value.state !== 'disconnected'
  }

  /** A new grant for `grantedScopes`. */
  async #renew(config: ShopifyConfig): Promise<void> {
    if (!(await this.#mayContact())) return
    const ring = await this.#d.keyring()
    if (ring.ok) await this.#grant(ring.ring, config, await this.#d.upstream())
  }

  /**
   * Stage 1 M3 (card details, #488): what an approval card shows beside the ids (card-facts.ts), read from the store the
   * action is for (`expect.shop`, `expect.connectedAtMs`, checked as a write's are, again before each query). At most four
   * queries (orders, variants, a refund's or a discount code's lookup, and why Shopify refused a refund's), no retry. The customer is asked only when the grant holds `read_customers`; variants
   * only when it holds `read_products` or `write_products` (else `variants: null`). Orders or variants that fail or don't read fail the whole
   * answer: the card then shows its ids only. A refund's check that does is left out, and the card says it wasn't checked;
   * one Shopify refuses outright is a reason of its own, found with that fourth query, and no card is made.
   */
  async cardFacts(req: CardFactsRequest): Promise<HubResult<CardFacts>> {
    if (req.orderIds.length === 0 && req.variantIds.length === 0 && req.refund === undefined && req.discountCode === undefined) return { ok: true, value: { orders: null, variants: null } }
    const config = this.#d.config()
    if (!config) return err('not_configured', 'shopify_write')
    if (config.shop !== req.expect.shop) return err('connect_stale', 'shop')
    const ready = async (): Promise<HubResult<CardFacts> | null> => {
      if (this.#d.config()?.shop !== req.expect.shop) return err('connect_stale', 'shop')
      const state = checkShopifyAccountState(await this.#d.accountStatus(req.accountId), req.expect.connectedAtMs)
      return state && !state.ok ? { ok: false, error: state.error } : null
    }
    const before = await ready()
    if (before) return before
    const ring = await this.#d.keyring()
    if (!ring.ok) return err('key_unavailable')
    const upstream = await this.#d.upstream()
    const acquired = await this.#acquire(ring.ring, config, upstream, req.discountCode === undefined ? [] : [DISCOUNTS_WRITE_SCOPE])
    // Said on its own, so nobody is asked to approve a code this app can't make or end.
    if (!acquired.ok && acquired.detail === `missing ${DISCOUNTS_WRITE_SCOPE}`) return { ok: true, value: { orders: null, variants: null, discount: { state: 'no_permission' } } }
    if (!acquired.ok) return err(acquired.code, acquired.detail)

    const ask = async <T>(doc: LookupDoc, read: (data: Record<string, unknown>) => T | null, refused?: () => Promise<T>): Promise<HubResult<T>> => {
      const blocked = await ready()
      if (blocked) return blocked as HubResult<T>
      const answer = await postMutation(upstream, config, acquired.token, doc, this.#d.writeTimeoutMs)
      if (!answer.ok) {
        if (answer.result.ok === false && answer.result.error.code === 'credentials_rejected') this.#dropRejected(acquired.envelope)
        logRefusedPaths('card_facts', answer)
        if (answer.refusedQuery && refused !== undefined) return { ok: true, value: await refused() }
        return { ok: false, error: answer.result.ok ? hubError('internal') : answer.result.error }
      }
      const value = read(answer.data)
      return value === null ? err('upstream_unavailable', 'card_facts') : { ok: true, value }
    }
    let orders: CardFacts['orders'] = null
    if (req.orderIds.length > 0) {
      const r = await ask(ordersDoc(req.orderIds, holdsScope(acquired.scopes, 'read_customers')), d => readOrders(req.orderIds, d))
      if (!r.ok) return r
      orders = r.value
      if (!reachesOldOrders(acquired.scopes) && orders.some(o => !o.found)) {
        orders = orders.map(o => (o.found ? o : { ...o, outOfReach: true }))
        this.#endOldGrant(acquired.envelope)
      }
    }
    let variants: CardFacts['variants'] = null
    if (req.variantIds.length > 0 && holdsScope(acquired.scopes, 'read_products')) {
      const r = await ask(variantsDoc(req.variantIds), d => readVariants(req.variantIds, d))
      if (!r.ok) return r
      variants = r.value
    }
    if (req.discountCode !== undefined) {
      const discount = await ask(discountDoc(req.discountCode), discountFacts)
      return discount.ok ? { ok: true, value: { orders, variants, discount: discount.value } } : discount
    }
    if (req.refund === undefined) return { ok: true, value: { orders, variants } }
    const asked = req.refund
    const refund = await ask(refundLookup(asked), d => refundFacts(d, asked), async () => {
      const seen = await ask(refundRefused.document(asked), d => d)
      return refusedRefundFacts(asked, refundRefused.why(seen.ok ? seen.value : null, asked))
    })
    return { ok: true, value: { orders, variants, ...(refund.ok ? { refund: refund.value } : {}) } }
  }

  /**
   * What a refused write says of the token it went with. A permission the grant lists but Shopify no longer allows ends
   * the token and keeps its scopes: the next write, or the next `grantedScopes`, asks for a grant that lists what is true.
   */
  #afterRefusal(result: WriteResult, sent: Envelope): void {
    if (result.ok) return
    if (result.error.code === 'credentials_rejected') return this.#dropRejected(sent)
    if (result === ORDER_OUT_OF_REACH) return this.#endOldGrant(sent)
    if (result.error.code === 'upstream_rejected' && result.error.message.includes('ACCESS_DENIED')) this.#endToken(sent)
  }

  /**
   * After an order the grant couldn't reach: the store's owner may have added `read_all_orders` since the grant, so the
   * token ends and the next call asks for a new one. A grant newer than `SCOPES_ASK_AGAIN_MS` is believed, so a batch of
   * such orders doesn't ask once for each.
   */
  #endOldGrant(sent: Envelope): void {
    if (this.#d.now() - (this.#read()?.obtainedAtMs ?? 0) >= SCOPES_ASK_AGAIN_MS) this.#endToken(sent)
  }

  /** Ends the token and keeps its scopes, unless a newer one was saved since. */
  #endToken(sent: Envelope): void {
    const r = this.#read()
    if (r?.token && sameEnvelope(r.token, sent)) this.#d.store.put(WRITE_RECORD_KEY, { ...r, token: null, expiresAtMs: null } satisfies WriteTokenRecord)
  }

  /**
   * A 401 on the write: the token was revoked (or the app uninstalled), so it is deleted and the next write grants a new
   * one instead of reusing it until it expires. Only when the stored token is still the one that was rejected, so a
   * newer grant that landed during the send is kept. Synchronous: read and delete with no await in between.
   */
  #dropRejected(rejected: Envelope): void {
    const r = this.#read()
    if (!r?.token || !sameEnvelope(r.token, rejected)) return
    this.#d.store.delete(WRITE_RECORD_KEY)
    log('signin_grant', { accountId: SHOPIFY_WRITE_SIGNIN_ACCOUNT, code: 'credentials_rejected', state: 'failed' })
  }
}
