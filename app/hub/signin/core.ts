// The SignIn state machine over an injected store, clock, alarm and upstream, so the Node project tests all of it.
// signin.ts is a thin wrapper over ctx.storage.kv, ctx.storage.setAlarm and Date.now().
//
// Rules this file keeps (brief section 5; Durable Objects rules, read 2026-11-20):
// - One record under one key, written whole by one put, so it's never half written.
// - Every write after an await re-reads the record and writes only if `generation` is unchanged and the state isn't
//   `disconnected`. Re-encryption also requires the envelope it opened to be the one still stored. A refresh racing a
//   disconnect can't bring a token back.
// - Single flight: every path that needs a grant awaits one in-memory promise. It carries no token, only the outcome.
// - No plaintext token, client secret or upstream body is stored, logged or returned. A token lives in locals only.
//
// The v1 and v2 paths below serve the client-credentials accounts (Shopify) only; Slack is a connection by address.
//
// Stage 1 M4-R1 adds a connection's record, version 3 (`kind: 'mcp_runtime'`, connections/record.ts), in an
// `mcp:<slug>` object's same `record` key, and `connectionCall` (connections/call.ts). The two never mix: every v1 and
// v2 path refuses a connection account up front, `#read` throws on a v3 record (so a path that slipped past fails loud,
// as `internal`, and writes nothing), `#write` never puts a v1 or v2 record for a connection account, and a v3 record is
// written only through `#putConnection`, whole and checked. Later packages fill connections/hooks.ts, never this file.
//
// Stage 1 M4-O1a adds a connection's sign-in return leg here (oauth/flow.ts holds the rules): completeConnect and
// failConnect on a state whose prefix is a connection account take the pending item (one use, the member it was
// started by), then flow.ts checks `iss`, exchanges the code, runs the check with the staged tokens and
// saves them in one synchronous step. The return's member and `iss` are required there: a missing or
// malformed one is `invalid_args` before the take. Every refusal before the take is `invalid_args` or `state_invalid`
// (#686). The start is the `signinStart` operation (connectionOp), which gets the pending store, randomness and the
// hub's one return address here.
import type { AccountStatus, CardStockFacts, CardStockIds, HubResult, SignInState } from '../index/contract'
import type { Readiness } from '../registry/registry'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { open } from '../crypto/envelope'
import { checkReadDocument } from '../scope/graphql'
import { checkVariables } from '../scope/variables'
import { FIELD_NOT_ALLOWED, type Upstream } from './provider'
import { callWeb, channelInfo, LIST_LIMIT, parseChannel, POSTABLE_CHANNEL, refusalFor, type WebOutcome } from '../connectors/slack/web'
import { slackRefusal } from '../connectors/slack/connection'
import type { SlackChannel, SlackPostExpect, SlackPostRequest } from '../connectors/slack/contract'
import { boundNotice, composeSlack, isAppOrigin } from '../../shared/notify/bound'
import { linkPath } from '../../shared/notify/links'
import { connectTimeOf, isStoredConnection, type ConnectionRecord } from '../connections/record'
import { stateAccount } from '../oauth/protocol'
import { normalize, isConnectionAccount, RECORD, SCOPE_ASK_AGAIN_MS, instant, usable, refreshDueAt, type SignInRecord, type CoreStatus, type ProtectedReadRequest, type QueryRequest } from './core-shared'
import { sha256Hex } from '../connections/hash'
export { normalize, isConnectionAccount, EXPIRY_MARGIN_MS, BACKOFF_MS, MAX_PENDING_TTL_MS, MAX_COUNTER_TTL_MS, REJECTED_COOLDOWN_MS, SCOPE_ASK_AGAIN_MS, usable, refreshDueAt, backoffFor } from './core-shared'
export type { SignInRecord, SignInRecordV2, SyncStore, AlarmControl, ConnectorScopes, SignInDeps, CoreStatus, ProtectedReadRequest, QueryRequest, GrantOutcome } from './core-shared'
import { SignInCoreConnections } from './core-connections'

export class SignInCore extends SignInCoreConnections {
  // ---------- a connection's sign-in return (route B; a state whose prefix isn't a connection's is refused) ----------

  async completeConnect(req: { state: string; code: string; memberId: string; iss?: unknown }): Promise<HubResult<{ accountId: string }>> {
    if (typeof req !== 'object' || req === null || typeof req.code !== 'string' || req.code.length === 0) return err('invalid_args')
    if (typeof req.state === 'string' && isConnectionAccount(stateAccount(req.state))) return this.completeConnection(req)
    log('connect_complete', { code: 'state_invalid' })
    return err('state_invalid')
  }

  async failConnect(req: { state: string; memberId: string; iss?: unknown }): Promise<HubResult<{ accountId: string | null }>> {
    if (typeof req !== 'object' || req === null) return err('invalid_args')
    if (typeof req.state === 'string' && isConnectionAccount(stateAccount(req.state))) return this.failConnection(req)
    log('connect_complete', { code: 'state_invalid' })
    return ok({ accountId: null })
  }

  // ---------- the stub's methods ----------

  async query(req: QueryRequest): Promise<HubResult<{ data: unknown }>> {
    if (typeof req !== 'object' || req === null) return err('invalid_args')
    const { accountId, document, variables, apiVersion } = req
    if (typeof accountId !== 'string') return err('invalid_args')
    if (typeof apiVersion !== 'string' || !this.d.readProvider.apiVersion.test(apiVersion)) return err('invalid_args', 'apiVersion')
    if (variables !== undefined && (typeof variables !== 'object' || variables === null || Array.isArray(variables))) {
      return err('invalid_args', 'variables')
    }
    // The read-only check comes before any token is opened.
    const doc = checkReadDocument(document)
    if (!doc.ok) return err(doc.code)
    // P5 (p5-w2): variables are plain JSON within 16 KiB, and the level 1 allowlist of fields, arguments, `query` keys and
    // sort keys holds, for every document.
    // Only the plain copy is used from here on: the input itself is never serialised.
    const vars = checkVariables(variables)
    if (!vars.ok) return err('invalid_args', 'variables')
    if (!this.d.readProvider.checkFields(document as string, vars.value).ok) return err('invalid_args', FIELD_NOT_ALLOWED)
    const read = this.d.readProvider.prepareRead(document as string, vars.value)

    return this.send(accountId, apiVersion, read)
  }

  /**
   * One of the provider's own fixed reads, built here from checked arguments and sent with the account's token. It never
   * takes a document, so nothing a script writes reaches it; a read of customer details is refused unless the call says
   * it may (`customerDetails`), as a document naming a refused field is.
   */
  async protectedRead(req: ProtectedReadRequest): Promise<HubResult<{ data: unknown }>> {
    if (typeof req !== 'object' || req === null) return err('invalid_args')
    const { accountId, name, args, apiVersion } = req
    if (typeof accountId !== 'string' || typeof name !== 'string') return err('invalid_args')
    if (typeof apiVersion !== 'string' || !this.d.readProvider.apiVersion.test(apiVersion)) return err('invalid_args', 'apiVersion')
    const read = this.d.readProvider.protectedRead(name, args, { customerDetails: req.customerDetails === true })
    if (!read.ok) return read.why === 'blocked' ? err('invalid_args', FIELD_NOT_ALLOWED) : err('invalid_args', read.why === 'args' ? 'variables' : undefined)
    return this.send(accountId, apiVersion, read)
  }

  /**
   * The names of a stock card's item and location, read by the provider's own fixed document from the store the card is
   * for (`shop`): another store, or a paused account, answers nothing.
   */
  async cardStock(accountId: string, shop: string, stock: CardStockIds): Promise<HubResult<CardStockFacts>> {
    if (isConnectionAccount(accountId)) return err('not_configured')
    const r = this.recordFor(accountId)
    if (!r) return err('internal')
    if (r.paused) return err('paused')
    if (this.d.shopify()?.shop !== shop) return err('connect_stale', 'shop')
    const read = this.d.readProvider.cardStockRead(stock)
    const sent = await this.send(accountId, read.apiVersion, read)
    if (!sent.ok) return sent
    const names = this.d.readProvider.readCardStock(stock, sent.value.data)
    return names === null ? err('upstream_unavailable', 'card_stock') : ok(names)
  }

  /** One read with the account's token: a 401 grants once and re-sends once. */
  private async send(accountId: string, apiVersion: string, read: { document: string; variables: Record<string, unknown> | undefined }): Promise<HubResult<{ data: unknown }>> {
    if (isConnectionAccount(accountId)) return err('not_configured')
    const r = this.recordFor(accountId)
    if (!r) return err('internal')
    const config = this.d.shopify()
    if (!config) return err('not_configured')
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')

    const first = await this.acquire(accountId, ring.ring, true)
    if (!first.ok) return err(first.code, first.detail)
    const upstream = await this.d.upstream()
    const sent = await this.d.readProvider.sendRead(upstream, config, first.token, apiVersion, read.document, read.variables)
    if (sent.kind === 'result') return sent.result

    // A 401: grant once if the token we used is still the current one, then re-send once. Only reads are re-sent.
    const now = this.recordFor(accountId)
    if (!now) return err('internal')
    if (now.generation === first.generation) {
      const g = await this.grant(accountId)
      if (!g.ok) return err(g.code, g.detail)
    }
    const second = await this.acquire(accountId, ring.ring, false)
    if (!second.ok) return err(second.code, second.detail)
    const resent = await this.d.readProvider.sendRead(upstream, config, second.token, apiVersion, read.document, read.variables)
    if (resent.kind === 'result') return resent.result
    // A second 401: rejected. The token is deleted under the generation check.
    this.grantFailed(accountId, second.generation, 'credentials_rejected')
    return err('credentials_rejected')
  }

  /**
   * A client credentials account's token, granted now if it has none (P5 #337: a test shop's object before the turn's
   * prompt reads its status, so the prompt names what the turn's reads will use). The token endpoint only, no read.
   */
  async warm(accountId: string): Promise<HubResult<{ state: SignInState }>> {
    if (isConnectionAccount(accountId)) return err('not_configured')
    if (!this.recordFor(accountId)) return err('internal')
    if (!this.d.shopify()) return err('not_configured')
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')
    const got = await this.acquire(accountId, ring.ring, true)
    if (!got.ok) return err(got.code, got.detail)
    return ok({ state: this.recordFor(accountId)!.state })
  }

  /**
   * The scopes the account's grant holds, for a read that needs `scope`. With no usable token one is granted first (`warm`),
   * and its failure is the answer: a rejected sign-in stays that, and never reads as a permission the store hasn't given.
   * A grant that lacks `scope` and is `SCOPE_ASK_AGAIN_MS` old is asked again, once: an Admin may have added the
   * permission since, and the next refresh is hours away. A try that failed counts toward that time as a grant does, so
   * a token endpoint that is down or throttling is asked once in it, and its failure is the answer until then. The token
   * endpoint only, no read.
   */
  async grantedFor(accountId: string, scope: string): Promise<HubResult<{ scopes: string[] }>> {
    if (typeof scope !== 'string') return err('invalid_args', 'scope')
    const warmed = await this.warm(accountId)
    if (!warmed.ok) return warmed
    const held = this.recordFor(accountId)
    if (!held) return err('internal')
    if (!held.scopes.includes(scope) && this.d.now() - (held.obtainedAtMs ?? 0) >= SCOPE_ASK_AGAIN_MS) {
      if (held.lastError && this.d.now() - held.lastError.atMs < SCOPE_ASK_AGAIN_MS) return err(held.lastError.code)
      const g = await this.grant(accountId)
      if (!g.ok) return err(g.code, g.detail)
    }
    const r = this.recordFor(accountId)
    return r ? ok({ scopes: [...r.scopes] }) : err('internal')
  }

  status(accountId: string): HubResult<CoreStatus> {
    if (isConnectionAccount(accountId)) {
      const s = this.connectionStatus(accountId)
      return s.ok ? ok({ accountId, state: s.value.state, kid: s.value.kid, expiresAt: s.value.expiresAt, scopes: s.value.scopes, lastError: s.value.lastError }) : s
    }
    const r = this.recordFor(accountId)
    if (!r) return err('internal')
    return ok({
      accountId,
      state: r.state,
      kid: r.token?.kid ?? null,
      expiresAt: r.expiresAtMs !== null && r.token ? instant(r.expiresAtMs) : null,
      scopes: [...r.scopes],
      lastError: r.lastError ? { code: r.lastError.code, at: instant(r.lastError.atMs) } : null,
    })
  }

  async reencrypt(accountId: string): Promise<HubResult<{ kid: string; changed: boolean }>> {
    if (isConnectionAccount(accountId)) return this.reencryptConnection(accountId)
    const r = this.recordFor(accountId)
    if (!r) return err('internal')
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')
    let changed = false
    // Pending `pkce` items live 10 minutes and aren't re-sealed.
    for (const field of ['token', 'refresh'] as const) {
      const current = this.recordFor(accountId)
      if (!current) return err('internal')
      const envelope = current[field] ?? null
      if (!envelope || envelope.kid === ring.ring.current) continue
      const opened = await open(ring.ring, accountId, field, envelope)
      if (!opened.ok) {
        log(opened.reason === 'key_missing' ? 'signin_key_missing' : 'hub_internal', { accountId, kid: envelope.kid, code: 'key_unavailable' })
        return err('key_unavailable')
      }
      if (await this.lazyReseal(accountId, ring.ring, current, field, opened.plaintext)) changed = true
    }
    const after = this.recordFor(accountId)
    if (!after) return err('internal')
    // The kid of any envelope still under an old key, so the rotation runbook's "new kid" check is honest.
    const stale = [after.token, after.refresh].find(e => e && e.kid !== ring.ring.current)
    return ok({ kid: stale?.kid ?? after.token?.kid ?? ring.ring.current, changed })
  }

  /** P5's caller. Token and refresh deleted, generation + 1, alarm deleted. */
  async disconnect(accountId: string, as?: string): Promise<HubResult<{ generation: number; revoked?: boolean }>> {
    if (isConnectionAccount(accountId)) return this.disconnectConnection(accountId, as)
    const r = this.recordFor(accountId)
    if (!r) return err('internal')
    // connectedAtMs is kept here: nothing leaves `disconnected` now. A future reconnect path for a client-credentials
    // account (a grant out of `disconnected`) must clear connectedAtMs first, or the grant's
    // `r1.connectedAtMs ?? grant.startMs` would keep the old connect date.
    const next: SignInRecord = {
      ...r,
      state: 'disconnected',
      generation: r.generation + 1,
      token: null,
      refresh: null,
      obtainedAtMs: null,
      expiresAtMs: null,
      scopes: [],
    }
    this.write(next)
    try {
      await this.d.alarm.delete()
    } catch {
      // Harmless: an alarm that still fires finds the record disconnected and does nothing.
      log('hub_internal', { accountId, code: 'alarm_op', generation: next.generation })
    }
    return ok({ generation: next.generation })
  }

  /** The alarm. Catches everything and sets its own next alarm, so the platform's retries never decide. */
  async alarm(): Promise<void> {
    try {
      this.sweepPending()
      // A connection's object and the index object: only the one-time items are swept.
      const raw = this.d.store.get<unknown>(RECORD)
      if (isStoredConnection(raw)) {
        await this.ensureSweepAlarm(raw.accountId)
        return
      }
      const r = this.read()
      if (!r || r.state === 'disconnected') {
        // Nothing else sets an alarm here, so live one-time items (W2's counters) would never be swept.
        await this.ensureSweepAlarm(r?.accountId ?? '')
        return
      }
      const nowMs = this.d.now()
      const due = refreshDueAt(r)
      if (usable(r, nowMs) && due !== null && nowMs < due) {
        // A repeated alarm that isn't due: no grant, no record change; the refresh alarm stays where it was.
        await this.d.alarm.set(due)
        return
      }
      const outcome = await this.grant(r.accountId)
      if (!outcome.ok) await this.scheduleBackoff()
    } catch {
      log('hub_internal', { code: 'internal' })
      try {
        await this.scheduleBackoff()
      } catch {
        log('hub_internal', { code: 'internal' })
      }
    }
  }

  // ---------- readiness and status ----------

  /** For the gateway (P5 W1 section 6): whether this account's tools are served now. Writes nothing. */
  async ready(accountId: string): Promise<HubResult<Readiness>> {
    // A connection's tools aren't the registry's (connectionCall serves them, N35).
    if (isConnectionAccount(accountId)) return ok({ ready: false, code: 'not_configured' })
    const r = this.read()
    if (r && r.accountId !== accountId) return err('internal')
    return ok(r?.paused ? { ready: false, code: 'paused' } : { ready: true })
  }

  /** H0's status plus P5's fields. */
  async accountStatus(accountId: string, as?: string): Promise<HubResult<AccountStatus>> {
    if (isConnectionAccount(accountId)) return this.connectionHiddenFrom(accountId, as) ? err('unknown_tool') : this.connectionStatus(accountId)
    const base = this.status(accountId)
    if (!base.ok) return base
    const raw = this.read()
    const r = normalize(raw ?? this.fresh(accountId))
    // A client-credentials record granted before connectedAtMs was kept: its current token's grant time. That is the
    // latest grant, so the first connect was at or before it (an upper bound on the true connect time, never the clock).
    // Read and written with no await in between, so it can't overwrite a newer record; later reads and refresh grants
    // keep it. A record that never held a token (a failed first grant) gets no date.
    if (raw && r.connectedAtMs === null && r.obtainedAtMs !== null && (r.state === 'active' || r.state === 'failed')) {
      r.connectedAtMs = r.obtainedAtMs
      this.write({ ...raw, connectedAtMs: r.obtainedAtMs })
    }
    return ok({
      ...base.value,
      paused: r.paused,
      kind: 'client_credentials',
      connectedBy: r.connectedBy,
      connectedAt: r.connectedAtMs !== null ? instant(r.connectedAtMs) : null,
      revokeFailedAt: r.revokeFailedAtMs !== null ? instant(r.revokeFailedAtMs) : null,
      needsReconnect: false,
    })
  }

  /** Pause keyed by account, any kind (OC-W1-8). Doesn't touch the token or either counter. */
  async setPaused(accountId: string, paused: boolean, as?: string): Promise<HubResult<{ paused: boolean }>> {
    if (typeof paused !== 'boolean') return err('invalid_args', 'paused')
    if (isConnectionAccount(accountId)) return this.pauseConnection(accountId, paused, as)
    const r = this.recordFor(accountId)
    if (!r) return err('internal')
    this.write({ ...r, paused })
    return ok({ paused })
  }

  // ---------- P5 (p5-w4): Slack delivery, the choke point, on the brand's Slack connection (open-tools T3b) ----------
  // Three methods and no generic one (p5-w4.md section 6, OC-W4-4 and OC-W4-9), each on a connection bound to Slack's
  // endpoint only (connectors/slack/connection.ts). Each starts with the gate: listed, not paused, signed in, and its
  // token opened (renewed first when due), so a paused or signed-out connection answers before any upstream request.
  // One send, no retry. The token goes only to `https://slack.com/api/` (web.ts `callWeb`, its host fixed there).

  /** The gate: the Slack connection's record and its `Authorization` value, or why it can't be used now. */
  async #slackGate(accountId: string): Promise<HubResult<{ record: ConnectionRecord; authorization: string; upstream: Upstream }>> {
    const r = this.slackRecord(accountId)
    if (!r) return err('not_configured')
    const refused = slackRefusal(r)
    if (refused) return err(refused)
    const a = await this.slackAuthorization(r)
    if (!a.ok) return a
    return ok({ record: r, authorization: a.value, upstream: await this.d.upstream() })
  }

  #webError<T>(out: Exclude<WebOutcome, { kind: 'ok' }>): HubResult<T> {
    return out.kind === 'unauthorized' ? err('credentials_rejected') : err(out.code, out.detail, out.retryAfterMs)
  }

  async #channelInfo(authorization: string, upstream: Upstream, channelId: string): Promise<HubResult<SlackChannel>> {
    const out = await channelInfo(upstream, authorization, channelId)
    return out.kind === 'channel' ? ok(out.channel) : this.#webError(out)
  }

  /** `conversations.info` for one channel id (C or G). */
  async slackChannelInfo(accountId: string, channelId: string): Promise<HubResult<SlackChannel>> {
    if (typeof channelId !== 'string' || !/^[CG][A-Z0-9]{2,20}$/.test(channelId)) return err('invalid_args', 'channelId')
    const g = await this.#slackGate(accountId)
    if (!g.ok) return g
    return this.#channelInfo(g.value.authorization, g.value.upstream, channelId)
  }

  /** `conversations.list`: public channels, archived ones excluded, 200 a page. */
  async slackChannelList(accountId: string, cursor?: string): Promise<HubResult<{ channels: SlackChannel[]; nextCursor: string | null }>> {
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^[A-Za-z0-9+/=_-]{1,500}$/.test(cursor))) return err('invalid_args', 'cursor')
    const g = await this.#slackGate(accountId)
    if (!g.ok) return g
    const params: Record<string, string> = { types: 'public_channel', exclude_archived: 'true', limit: String(LIST_LIMIT) }
    if (cursor !== undefined) params.cursor = cursor
    const out = await callWeb(g.value.upstream, g.value.authorization, 'conversations.list', params)
    if (out.kind !== 'ok') return this.#webError(out)
    if (!Array.isArray(out.body.channels)) return err('upstream_unavailable')
    const channels: SlackChannel[] = []
    for (const raw of out.body.channels as unknown[]) {
      const c = parseChannel(raw)
      if (!c) return err('upstream_unavailable')
      channels.push(c)
    }
    const meta = out.body.response_metadata as { next_cursor?: unknown } | undefined
    const next = typeof meta?.next_cursor === 'string' && /^[A-Za-z0-9+/=_-]{1,500}$/.test(meta.next_cursor) ? meta.next_cursor : null
    return ok({ channels, nextCursor: next })
  }

  /**
   * The only Slack post (section 6): the id's shape, the gate, the bounds with the one escape, the channel re-checked at
   * Slack, then `chat.postMessage` with a parameter object built here from exactly `channel`, `text`, `unfurl_links` and
   * `unfurl_media`, so no caller can add `link_names`, `parse`, `blocks`, `thread_ts` or anything else.
   */
  async slackPost(accountId: string, req: SlackPostRequest, expect?: SlackPostExpect): Promise<HubResult<{ ts: string }>> {
    const started = this.d.now()
    const channelId = typeof req === 'object' && req !== null && typeof req.channelId === 'string' ? req.channelId : ''
    const result = await this.#post(accountId, req, expect)
    log('hub_delivery', {
      accountId,
      code: result.ok ? 'ok' : result.error.code,
      ms: this.d.now() - started,
      channelHash: POSTABLE_CHANNEL.test(channelId) ? (await sha256Hex(channelId)).slice(0, 12) : undefined,
    })
    return result
  }

  /**
   * Synchronous: the stored record against the outbox's expectation (the connection the post was approved on, by its
   * connect time, record.ts `connectTimeOf`: a removed and re-added connection, or one disconnected and signed in again, is
   * another). Null when the post may go.
   */
  #postExpectRefusal(accountId: string, expect: SlackPostExpect): HubResult<never> | null {
    const r = this.slackRecord(accountId)
    if (!r) return err('not_configured')
    const refused = slackRefusal(r)
    if (refused) return err(refused)
    if (connectTimeOf(r) !== expect.connectedAtMs) return err('connect_stale', 'connectedAtMs')
    return null
  }

  async #post(accountId: string, req: SlackPostRequest, expect?: SlackPostExpect): Promise<HubResult<{ ts: string }>> {
    if (typeof req !== 'object' || req === null) return err('invalid_args')
    if (expect !== undefined && (typeof expect !== 'object' || expect === null || !Number.isSafeInteger(expect.connectedAtMs))) {
      return err('invalid_args', 'expect')
    }
    if (typeof req.channelId !== 'string' || !POSTABLE_CHANNEL.test(req.channelId)) return err('invalid_args', 'channelId')
    if (typeof req.title !== 'string' || typeof req.text !== 'string') return err('invalid_args')
    // The pure steps first, so a doomed post costs no token read, refresh or Slack call. Steps 1 and 2 again
    // (idempotent on the server's output), then the escape, once. `report` keeps the line breaks the server left; a
    // `message` already arrives on one line.
    const b = boundNotice({ title: req.title, text: req.text, format: 'report' }, { escape: true })
    if (!b.ok) return err('invalid_args', b.reason)
    let appLink: { origin: string; path: string } | null = null
    if (req.link !== undefined) {
      const path = linkPath(req.link)
      if (path === null) {
        log('hub_delivery', { accountId, code: 'link_dropped' })
      } else {
        const origin = this.d.appOrigin?.()
        if (!isAppOrigin(origin)) return err('not_configured', 'APP_ORIGIN')
        appLink = { origin, path }
      }
    }
    if (expect !== undefined) {
      const early = this.#postExpectRefusal(accountId, expect)
      if (early) return early
    }
    const g = await this.#slackGate(accountId)
    if (!g.ok) return g
    const info = await this.#channelInfo(g.value.authorization, g.value.upstream, req.channelId)
    if (!info.ok) return info
    const refused = refusalFor(info.value)
    if (refused) return err('connect_refused', refused)
    if (expect !== undefined) {
      // The outbox's post. The record check below and the `chat.postMessage` send start with no await in between, so a
      // pause, sign-out, remove or re-add that landed during the token gate or `conversations.info` is seen here.
      const stale = this.#postExpectRefusal(accountId, expect)
      if (stale) return stale
    }
    const params = { channel: req.channelId, text: composeSlack(b.title, b.text, appLink), unfurl_links: 'false', unfurl_media: 'false' }
    const out = await callWeb(g.value.upstream, g.value.authorization, 'chat.postMessage', params)
    if (out.kind !== 'ok') return this.#webError(out)
    const ts = out.body.ts
    return typeof ts === 'string' && /^\d{1,12}\.\d{1,8}$/.test(ts) ? ok({ ts }) : err('upstream_unavailable')
  }
}
