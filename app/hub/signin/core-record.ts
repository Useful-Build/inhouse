// SignInCore, part 1 of 4: its fields, the v1 and v2 record, grants, token access, the pending items, the alarm helpers and refresh. core.ts is the entry: the class is split in layers, each extending the one before.
import type { HubErrorCode, HubResult } from '../index/contract'
import { EraCache, type LegacySession } from '../connectors/mcp/sdk'
import { constantTimeEqual } from '../oauth/http'
import { defaultRandom, pinnedEndpoints, refreshTokens, revokeToken, type ClientCreds, type Endpoints, type Random, type TokenFail } from '../oauth/protocol'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { open, sameEnvelope, seal, type Envelope, type EnvelopeField } from '../crypto/envelope'
import type { KeyRing } from '../crypto/keyring'
import { checkGrantedScopes, describeScopeMismatch } from '../scope/scopes'
import { createRenewalTracker } from '../oauth/flow'
import { isStoredConnection, type StoredConnection } from '../connections/record'
import { normalize, isConnectionAccount, RECORD, PENDING, COUNTER, EXPIRY_MARGIN_MS, MAX_PENDING_TTL_MS, MAX_COUNTER_TTL_MS, REJECTED_COOLDOWN_MS, usable, refreshDueAt, backoffFor, sha256Hex, type SignInRecord, type McpProvider, type SignInDeps, type GrantOutcome, type Acquired } from './core-shared'

export class SignInCoreRecord {
  protected readonly d: SignInDeps
  #inflight: Promise<GrantOutcome> | null = null
  /** The MCP session, in object memory only, keyed by the generation it started under. */
  protected session: LegacySession | null = null
  /** Each endpoint's MCP era, in object memory only, by credential generation. */
  protected readonly eras = new EraCache()
  /** Per-object OAuth renewal single-flight and backoff state. */
  protected readonly renewal = createRenewalTracker()

  constructor(deps: SignInDeps) {
    this.d = deps
  }

  // ---------- the record ----------

  /** A v1 or v2 record. Throws on a connection's (v3): a v1 or v2 path never reads one (the handler answers `internal`). */
  protected read(): SignInRecord | undefined {
    const raw = this.d.store.get<SignInRecord | StoredConnection>(RECORD)
    if (isStoredConnection(raw)) throw new Error('a v1 or v2 path reached a connection record')
    return raw
  }

  /** A v1 or v2 record, whole. Never for a connection account: that object holds only a v3 record. */
  protected write(r: SignInRecord): void {
    if (isConnectionAccount(r.accountId)) throw new Error('a v1 or v2 record for a connection account')
    this.d.store.put(RECORD, r)
  }

  protected fresh(accountId: string): SignInRecord {
    return {
      v: 1,
      accountId,
      state: 'empty',
      generation: 0,
      token: null,
      refresh: null,
      obtainedAtMs: null,
      expiresAtMs: null,
      scopes: [],
      failures: 0,
      lastError: null,
    }
  }

  /** The record for this account, or a fresh one. Null when the stored record belongs to another account. */
  protected recordFor(accountId: string): SignInRecord | null {
    const r = this.read()
    if (!r) return this.fresh(accountId)
    if (r.accountId !== accountId) {
      log('hub_internal', { accountId, code: 'account_mismatch' })
      return null
    }
    return r
  }

  /** A fresh OAuth record: v2, every field written. */
  #freshMcp(accountId: string): SignInRecord {
    return { ...normalize(this.fresh(accountId)), v: 2, kind: 'oauth_mcp' }
  }

  /** The OAuth record for this account, or a fresh one. Null on another account or a client-credentials record. */
  protected mcpRecord(accountId: string): SignInRecord | null {
    const r = this.read()
    if (!r) return this.#freshMcp(accountId)
    if (r.accountId !== accountId || r.kind !== 'oauth_mcp') {
      log('hub_internal', { accountId, code: 'account_mismatch' })
      return null
    }
    return r
  }

  /** The connector kind behind the account: the stored record's, else the registry's. Never the provider's presence. */
  protected async kind(accountId: string): Promise<'client_credentials' | 'oauth_mcp'> {
    const stored = this.read()?.kind
    if (stored) return stored
    if (!this.d.kindFor) return 'client_credentials'
    return (await this.d.kindFor(accountId)) ?? 'client_credentials'
  }

  /**
   * The connect callback's check (OC-W1-5): the record (or a fresh one) names this account and `connectEpoch` is the
   * one the connect started under. Any state allowed. A disconnect between start and callback bumps the epoch and wins.
   */
  protected connectCurrent(accountId: string, epochAtStart: number): SignInRecord | null {
    const r = this.read() ?? this.#freshMcp(accountId)
    if (r.accountId !== accountId || r.kind !== 'oauth_mcp' || (r.connectEpoch ?? 0) !== epochAtStart) return null
    return r
  }

  /** A post-await write is allowed only if nothing moved the record underneath. */
  protected stillCurrent(accountId: string, generation: number): SignInRecord | null {
    const r = this.read() ?? this.fresh(accountId)
    if (r.accountId !== accountId || r.generation !== generation || r.state === 'disconnected') return null
    return r
  }

  // ---------- grants ----------

  /** Single flight: every caller that needs a grant awaits the same promise. */
  protected grant(accountId: string): Promise<GrantOutcome> {
    if (this.#inflight) return this.#inflight
    const p = this.#doGrant(accountId).finally(() => {
      if (this.#inflight === p) this.#inflight = null
    })
    this.#inflight = p
    return p
  }

  async #doGrant(accountId: string): Promise<GrantOutcome> {
    const r0 = this.recordFor(accountId)
    if (!r0) return { ok: false, code: 'internal' }
    // An OAuth account refreshes; it can never reach the client-credentials grant.
    if (r0.kind === 'oauth_mcp') return this.#doRefresh(accountId)
    if (this.d.kindFor && (await this.d.kindFor(accountId)) === 'oauth_mcp') return { ok: false, code: 'not_configured' }
    if (r0.state === 'disconnected') return { ok: false, code: 'not_configured', detail: 'disconnected' }
    const g0 = r0.generation
    // A misconfiguration is a failed grant like any other: `failures` grows (so the alarm backs off) and status names it.
    const config = this.d.shopify()
    if (!config) return this.grantFailed(accountId, g0, 'not_configured')
    const scopes = await this.d.scopesFor(accountId)
    if (!scopes) return this.grantFailed(accountId, g0, 'not_configured')
    const ring = await this.d.keyring()
    if (!ring.ok) return this.grantFailed(accountId, g0, 'key_unavailable')
    const upstream = await this.d.upstream()

    const grant = await this.d.readProvider.requestGrant(upstream, config, this.d.now)
    if (!grant.ok) return this.grantFailed(accountId, g0, grant.code)

    const check = checkGrantedScopes(grant.scope, scopes)
    if (!check.ok) return this.grantFailed(accountId, g0, 'scope_mismatch', describeScopeMismatch(check))

    const token = await seal(ring.ring, accountId, 'token', grant.accessToken)
    const r1 = this.stillCurrent(accountId, g0)
    if (!r1) {
      log('signin_grant_discarded', { accountId, generation: g0 })
      return { ok: false, code: 'not_configured', detail: 'disconnected' }
    }
    const next: SignInRecord = {
      ...r1,
      state: 'active',
      generation: g0 + 1,
      token,
      refresh: null,
      obtainedAtMs: grant.startMs,
      expiresAtMs: grant.expiresAtMs,
      scopes: check.scopes,
      failures: 0,
      lastError: null,
      // A client-credentials account has no completeConnect: its first successful grant is when it was connected. Kept
      // through every refresh grant, so the Tools page's "since" never moves (disconnect leaves only via completeConnect).
      connectedAtMs: r1.connectedAtMs ?? grant.startMs,
    }
    this.write(next)
    log('signin_grant', { accountId, code: 'ok', generation: next.generation, kid: token.kid, state: 'active' })
    const due = refreshDueAt(next)
    if (due !== null) {
      try {
        await this.d.alarm.set(due)
      } catch {
        // The token is good, but no refresh is scheduled: visible in the log and in status() until the next grant.
        log('hub_internal', { accountId, code: 'alarm_op', generation: next.generation })
        const r2 = this.stillCurrent(accountId, next.generation)
        if (r2) this.write({ ...r2, lastError: { code: 'internal', atMs: this.d.now() } })
      }
    }
    return { ok: true, generation: next.generation }
  }

  protected grantFailed(accountId: string, g0: number, code: HubErrorCode, detail?: string): GrantOutcome {
    const r = this.stillCurrent(accountId, g0)
    if (!r) {
      log('signin_grant_discarded', { accountId, generation: g0, code })
      return { ok: false, code, detail }
    }
    const nowMs = this.d.now()
    const rejected = code === 'credentials_rejected' || code === 'scope_mismatch'
    const next: SignInRecord = rejected
      ? // Rejected or wrong scope: `failed`, and the old token is deleted.
        { ...r, state: 'failed', token: null, refresh: null, failures: r.failures + 1, lastError: { code, atMs: nowMs } }
      : // Network, timeout, 5xx or a malformed body: state unchanged; an active record keeps its token.
        { ...r, failures: r.failures + 1, lastError: { code, atMs: nowMs } }
    this.write(next)
    log('signin_grant', { accountId, code, generation: next.generation, state: next.state, failures: next.failures })
    return { ok: false, code, detail }
  }

  // ---------- token access ----------

  /** Opens a usable token, granting when there's none. Lazy re-encryption when it opened under an old kid. */
  protected async acquire(accountId: string, ring: KeyRing, allowGrant: boolean): Promise<Acquired> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = this.recordFor(accountId)
      if (!r) return { ok: false, code: 'internal' }
      if (r.state === 'disconnected') return { ok: false, code: 'not_configured', detail: 'disconnected' }
      if (usable(r, this.d.now()) && r.token) {
        const opened = await open(ring, accountId, 'token', r.token)
        if (opened.ok) {
          if (opened.kid !== ring.current) await this.lazyReseal(accountId, ring, r, 'token', opened.plaintext)
          // An await passed: the token must still be usable at send time.
          if (this.d.now() < r.expiresAtMs! - EXPIRY_MARGIN_MS) return { ok: true, token: opened.plaintext, generation: r.generation }
        } else {
          // Client credentials: a token we can't open is discarded and granted again.
          log(opened.reason === 'key_missing' ? 'signin_key_missing' : 'hub_internal', {
            accountId,
            kid: r.token.kid,
            code: 'key_unavailable',
          })
        }
      }
      if (!allowGrant) return { ok: false, code: 'credentials_rejected' }
      if (r.state === 'failed' && r.lastError?.code === 'credentials_rejected' && this.d.now() < r.lastError.atMs + REJECTED_COOLDOWN_MS) {
        return { ok: false, code: 'credentials_rejected' }
      }
      const g = await this.grant(accountId)
      if (!g.ok) return g
    }
    return { ok: false, code: 'upstream_unavailable' }
  }

  protected async lazyReseal(accountId: string, ring: KeyRing, r: SignInRecord, field: Exclude<EnvelopeField, 'pkce' | 'key'>, plaintext: string) {
    const before = r[field] ?? null
    const resealed = await seal(ring, accountId, field, plaintext)
    const now = this.stillCurrent(accountId, r.generation)
    if (!now || !sameEnvelope(now[field] ?? null, before)) {
      log('signin_grant_discarded', { accountId, generation: r.generation, kid: resealed.kid })
      return false
    }
    this.write({ ...now, [field]: resealed })
    log('signin_reencrypt', { accountId, kid: resealed.kid, generation: now.generation })
    return true
  }

  /** Re-seals a client registration if the stored envelope is still the one opened. No state or generation rule. */
  protected async resealClient(accountId: string, ring: KeyRing, before: Envelope, plaintext: string): Promise<boolean> {
    const resealed = await seal(ring, accountId, 'client', plaintext)
    const now = this.read()
    if (!now || now.accountId !== accountId || !sameEnvelope(now.client ?? null, before)) {
      log('signin_grant_discarded', { accountId, kid: resealed.kid })
      return false
    }
    this.write({ ...now, client: resealed })
    log('signin_reencrypt', { accountId, kid: resealed.kid, generation: now.generation })
    return true
  }

  /** One-time pending items (OC 14, for P5's OAuth state and PKCE verifier). */
  async putPending(key: string, data: unknown, ttlMs: number): Promise<HubResult<{ expiresAtMs: number }>> {
    if (typeof key !== 'string' || key.length === 0) return err('invalid_args')
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_PENDING_TTL_MS) {
      return err('invalid_args', 'ttlMs')
    }
    const id = PENDING + (await sha256Hex(key))
    const expiresAtMs = this.d.now() + ttlMs
    this.d.store.put(id, { data, expiresAtMs })
    return ok({ expiresAtMs })
  }

  async takePending(key: string): Promise<HubResult<unknown | null>> {
    if (typeof key !== 'string' || key.length === 0) return err('invalid_args')
    const id = PENDING + (await sha256Hex(key))
    const nowMs = this.d.now()
    const item = this.d.store.transactionSync(() => {
      const found = this.d.store.get<{ data: unknown; expiresAtMs: number }>(id)
      if (found) this.d.store.delete(id)
      return found
    })
    if (!item || nowMs >= item.expiresAtMs) return ok(null)
    return ok(item.data)
  }

  /**
   * P5 (p5-w2): code mode's caps. One synchronous read-increment-write: past `limit` nothing is written and `ok` is
   * false. A counter lives until `ttlMs` after its first bump (a later bump keeps that expiry); W1's alarm sweep clears it.
   */
  async bumpCounter(key: string, limit: number, ttlMs: number): Promise<HubResult<{ ok: boolean; count: number }>> {
    if (typeof key !== 'string' || key.length === 0 || key.length > 300) return err('invalid_args')
    if (!Number.isSafeInteger(limit) || limit < 1) return err('invalid_args', 'limit')
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_COUNTER_TTL_MS) return err('invalid_args', 'ttlMs')
    const id = COUNTER + key
    const nowMs = this.d.now()
    const out = this.d.store.transactionSync(() => {
      const found = this.d.store.get<{ count: number; expiresAtMs: number }>(id)
      const live = found && nowMs < found.expiresAtMs ? found : { count: 0, expiresAtMs: nowMs + ttlMs }
      if (live.count >= limit) return { ok: false, count: live.count, expiresAtMs: live.expiresAtMs }
      const next = { count: live.count + 1, expiresAtMs: live.expiresAtMs }
      this.d.store.put(id, next)
      return { ok: true, ...next }
    })
    try {
      await this.#ensureAlarmBy(out.expiresAtMs)
    } catch {
      log('hub_internal', { code: 'alarm_op' })
    }
    return ok({ ok: out.ok, count: out.count })
  }

  /** Expired one-time items under `pending:` and W2's `cm:`, for every record kind (P5's lock sweep). */
  protected sweepPending(): void {
    const nowMs = this.d.now()
    const expired: string[] = []
    for (const prefix of [PENDING, COUNTER]) {
      for (const [key, item] of this.d.store.list<{ expiresAtMs: number }>(prefix)) {
        if (nowMs >= item.expiresAtMs) expired.push(key)
      }
    }
    for (const key of expired) this.d.store.delete(key)
  }

  /** The earliest expiry of a live one-time item, or null. */
  #nextPendingExpiry(): number | null {
    let next: number | null = null
    for (const prefix of [PENDING, COUNTER]) {
      for (const [, item] of this.d.store.list<{ expiresAtMs: number }>(prefix)) {
        if (next === null || item.expiresAtMs < next) next = item.expiresAtMs
      }
    }
    return next
  }

  protected async scheduleBackoff(): Promise<void> {
    const r = this.read()
    if (!r || r.state === 'disconnected') return
    await this.d.alarm.set(this.d.now() + backoffFor(r.failures))
  }

  // ======================================================================================================
  // P5 (p5-w1): OAuth for connectors with an official MCP server. Brief sections 4 to 6.
  // ======================================================================================================

  protected random(): Random {
    return this.d.random ?? defaultRandom
  }

  protected async provider(accountId: string): Promise<McpProvider | null> {
    return this.d.provider ? this.d.provider(accountId) : null
  }

  /** Sets the alarm to `ms` unless one is already set earlier (setAlarm overrides, so read it first). */
  async #ensureAlarmBy(ms: number): Promise<void> {
    const current = this.d.alarm.get ? await this.d.alarm.get() : null
    if (current !== null && current <= ms) return
    await this.d.alarm.set(ms)
  }

  protected async ensureSweepAlarm(accountId: string): Promise<void> {
    const next = this.#nextPendingExpiry()
    if (next === null) return
    try {
      await this.#ensureAlarmBy(next)
    } catch {
      log('hub_internal', { accountId, code: 'alarm_op' })
    }
  }

  /** The client the hub authenticates as: the deployment's pre-registered one, or the sealed dynamic registration. */
  protected async clientCreds(accountId: string, ring: KeyRing, p: McpProvider, r: SignInRecord): Promise<ClientCreds | null> {
    if (p.connector.client === 'preregistered') {
      if (!p.clientConfig.clientId) return null
      return { clientId: p.clientConfig.clientId, clientSecret: p.clientConfig.clientSecret, authMethod: 'client_secret_post', expiresAtMs: null }
    }
    if (!r.client) return null
    const opened = await open(ring, accountId, 'client', r.client)
    if (!opened.ok) return null
    try {
      return JSON.parse(opened.plaintext) as ClientCreds
    } catch {
      return null
    }
  }

  protected endpoints(p: McpProvider, r: SignInRecord): Endpoints | null {
    return p.connector.client === 'preregistered' ? pinnedEndpoints(p.connector) : (r.endpoints ?? null)
  }

  /** Whether `token` equals the token stored for the account now (the live-token rule). Both stay in locals. */
  protected async isLive(accountId: string, ring: KeyRing, token: string): Promise<boolean> {
    const r = this.read()
    if (!r || r.accountId !== accountId || !r.token) return false
    const opened = await open(ring, accountId, 'token', r.token)
    return opened.ok && constantTimeEqual(opened.plaintext, token)
  }

  /** Best effort, and never a value equal to the live stored token (OC-W1-15). */
  protected async revokeUnlessLive(accountId: string, ring: KeyRing, p: McpProvider, r: SignInRecord, client: ClientCreds | null, token: string): Promise<void> {
    if (await this.isLive(accountId, ring, token)) return
    const endpoints = this.endpoints(p, r)
    if (!endpoints) return
    const ok = await revokeToken(await this.d.upstream(), p.connector, endpoints, client, token)
    if (!ok) log('revoke_failed', { accountId })
  }

  // ---------- refresh ----------

  /** Inside H0's single flight (`#grant`): one refresh at a time per account. */
  async #doRefresh(accountId: string): Promise<GrantOutcome> {
    const r0 = this.read()
    if (!r0 || r0.accountId !== accountId) return { ok: false, code: 'internal' }
    if (r0.state !== 'active' || !r0.refresh) return { ok: false, code: r0.state === 'disconnected' ? 'not_configured' : 'credentials_rejected' }
    const g0 = r0.generation
    const p = await this.provider(accountId)
    if (!p) return { ok: false, code: 'not_configured' }
    const ring = await this.d.keyring()
    if (!ring.ok) return this.#refreshFailed(accountId, g0, { ok: false, code: 'key_unavailable', cls: 'not_consumed' })
    const opened = await open(ring.ring, accountId, 'refresh', r0.refresh)
    const client = await this.clientCreds(accountId, ring.ring, p, r0)
    const endpoints = this.endpoints(p, r0)
    if (!opened.ok || !client || !endpoints) return this.#refreshFailed(accountId, g0, { ok: false, code: opened.ok ? 'not_configured' : 'key_unavailable', cls: 'not_consumed' })

    const upstream = await this.d.upstream()
    const startMs = this.d.now()
    const res = await refreshTokens(upstream, p.connector, endpoints, client, opened.plaintext)
    if (!res.ok) return this.#refreshFailed(accountId, g0, res)
    const t = res.tokens
    const token = await seal(ring.ring, accountId, 'token', t.accessToken)
    const refresh = t.refreshToken ? await seal(ring.ring, accountId, 'refresh', t.refreshToken) : r0.refresh
    const r1 = this.stillCurrent(accountId, g0)
    if (!r1) {
      log('signin_grant_discarded', { accountId, generation: g0 })
      await this.revokeUnlessLive(accountId, ring.ring, p, r0, client, t.accessToken)
      return { ok: false, code: 'not_configured', detail: 'disconnected' }
    }
    // The pair in one put: never half saved.
    const next: SignInRecord = {
      ...r1,
      generation: g0 + 1,
      token,
      refresh,
      obtainedAtMs: startMs,
      expiresAtMs: t.expiresInS !== null ? startMs + t.expiresInS * 1000 : null,
      scopes: t.scopes ?? r1.scopes,
      failures: 0,
      lastError: null,
      refreshUnclear: false,
      retryAtMs: null,
    }
    this.write(next)
    log('signin_grant', { accountId, code: 'ok', generation: next.generation, kid: token.kid, state: 'active' })
    const due = refreshDueAt(next)
    if (due !== null) {
      try {
        await this.d.alarm.set(due)
      } catch {
        log('hub_internal', { accountId, code: 'alarm_op', generation: next.generation })
      }
    }
    return { ok: true, generation: next.generation }
  }

  /** The earliest time the next refresh may go out: H0's backoff after the last failure, and any Retry-After. */
  protected refreshNotBefore(r: SignInRecord): number | null {
    if (r.failures === 0 && !r.refreshUnclear) return null
    const backoff = r.lastError ? r.lastError.atMs + backoffFor(r.failures) : 0
    return Math.max(backoff, r.retryAtMs ?? 0)
  }

  /** The three refresh classes (section 4): not consumed keeps the record; unclear allows one more send; spent fails. */
  #refreshFailed(accountId: string, g0: number, res: TokenFail): GrantOutcome {
    const r = this.stillCurrent(accountId, g0)
    if (!r) {
      log('signin_grant_discarded', { accountId, generation: g0, code: res.code })
      return { ok: false, code: res.code }
    }
    const nowMs = this.d.now()
    const spent = res.cls === 'spent' || (res.cls === 'unclear' && r.refreshUnclear === true)
    const next: SignInRecord = spent
      ? {
          ...r,
          state: 'failed',
          generation: r.generation + 1,
          token: null,
          refresh: null,
          failures: r.failures + 1,
          lastError: { code: 'credentials_rejected', atMs: nowMs },
          refreshUnclear: false,
        }
      : {
          ...r,
          failures: r.failures + 1,
          lastError: { code: res.code, atMs: nowMs },
          refreshUnclear: res.cls === 'unclear' ? true : r.refreshUnclear === true,
          retryAtMs: res.retryAfterMs !== undefined ? nowMs + res.retryAfterMs : null,
        }
    this.write(next)
    log('signin_grant', { accountId, code: spent ? 'credentials_rejected' : res.code, generation: next.generation, state: next.state, failures: next.failures })
    return spent ? { ok: false, code: 'credentials_rejected' } : { ok: false, code: res.code }
  }

  /** The alarm for an OAuth record: sweep (done), refresh a rotating token when due, else re-set at its due time. */
  protected async mcpAlarm(r: SignInRecord): Promise<void> {
    const accountId = r.accountId
    const rotating = r.state === 'active' && r.refresh !== null && r.expiresAtMs !== null
    if (rotating) {
      const due = refreshDueAt(r)
      const notBefore = this.refreshNotBefore(r)
      if (notBefore !== null && this.d.now() < notBefore) {
        // Backing off after a failed refresh (H0's schedule, or the upstream's Retry-After): wait until then.
        await this.d.alarm.set(notBefore)
      } else if (due !== null && this.d.now() < due && notBefore === null) {
        // An early (sweep) alarm never costs the proactive refresh.
        await this.d.alarm.set(due)
      } else {
        const outcome = await this.grant(accountId)
        if (!outcome.ok) await this.scheduleBackoff()
      }
    }
    await this.ensureSweepAlarm(accountId)
  }
}
