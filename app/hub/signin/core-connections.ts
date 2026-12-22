// SignInCore, part 2 of 3: a connection's sign-in return leg, its record (v3) and connectionCall, and the `__connections__` index. core.ts is the entry.
import type { AccountStatus, HubResult, SignInState } from '../index/contract'
import { stateAccount } from '../oauth/protocol'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { open, sameEnvelope, seal, type Envelope } from '../crypto/envelope'
import { changeCode, connectionCall as runConnectionCall, stopCode, type CallHost, type CallResult, type ConnectionCallRequest, type Fence } from '../connections/call'
import { connectionHooks as defaultConnectionHooks, objectOps as defaultObjectOps } from '../connections/hooks'
import { indexAdd, indexList, indexRemove, type IndexAdd, type IndexEntry } from '../connections/index'
import type { ResolvePublic } from '../connections/destinations'
import { endpointWithSettings } from '../connections/settings'
import { guardedSender } from '../connections/send'
import { judgedAs } from '../connections/defaults'
import { completeSignIn, failSignIn, signInItemOf } from '../oauth/flow'
import { ConnectReturnSchema } from '../index/schemas'
import { bindingOf, checkRecord, connectTimeOf, checkTransition, isStoredConnection, mayUse, upgraded, preparedRecord, rebound, sameBinding, sameDestinations, summaryOf, tombstoneOf, viewOf, withoutCredential, withPolicy, withRevs, type ConnectionBinding, type ConnectionRecord, type ConnectionTombstone, type StoredConnection } from '../connections/record'
import type { ConnectionBindingInput, ConnectionDestinations, ConnectionState, ConnectionSummary, ConnectionView } from '../index/contract'
import { isConnectionAccount, RECORD, instant } from './core-shared'
import { loadManifests, manifestFor, requiresSignIn } from '../connectors/mcp/manifests/index'
import { isSlackConnection } from '../connectors/slack/connection'
import { SignInCoreRecord } from './core-record'

export class SignInCoreConnections extends SignInCoreRecord {
  // ---------- Stage 1 M4-O1a: a connection's sign-in, the return leg ----------

  /**
   * The return's field, parsed: required, never read as "none" when missing. Null when it is absent or malformed (the
   * caller answers `invalid_args` before the state is taken).
   */
  #connectReturn(req: { iss?: unknown }): { iss: string[] | null } | null {
    const parsed = ConnectReturnSchema.safeParse({ iss: req.iss })
    return parsed.success ? parsed.data : null
  }

  /** Takes a connection's pending item: one use, spent whoever presents it; only its own member may use it. */
  async #takeConnection(state: string, memberId: unknown) {
    const taken = await this.takePending(state)
    const item = taken.ok ? signInItemOf(taken.value) : null
    if (!item || stateAccount(state) !== item.accountId) return null
    if (item.memberId !== memberId) return null
    return item
  }

  /** What the return leg runs over: this object's record, its guarded senders and the clock (oauth/flow.ts `ReturnHost`). */
  #returnHost(accountId: string) {
    return {
      read: () => this.#connection(accountId),
      update: (change: (r: ConnectionRecord) => ConnectionRecord | null) => this.#update(accountId, change),
      now: () => this.d.now(),
      keyring: () => this.d.keyring(),
      send: guardedSender({ destinations: () => this.#connection(accountId)?.binding.destinations ?? null, upstream: () => this.d.upstream(), resolvePublic: this.#resolvePublic(), bound: true }),
      revokeSend: (destinations: ConnectionDestinations) => guardedSender({ destinations: () => destinations, upstream: () => this.d.upstream(), resolvePublic: this.#resolvePublic(), bound: true }),
      ...(this.d.callTimeoutMs !== undefined ? { timeoutMs: this.d.callTimeoutMs } : {}),
      ...(this.d.policies ? { policies: this.d.policies } : {}),
    }
  }

  protected async completeConnection(req: { state: string; code: string; memberId: string; iss?: unknown }): Promise<HubResult<{ accountId: string }>> {
    const back = this.#connectReturn(req)
    if (!back) return err('invalid_args', 'return')
    const item = await this.#takeConnection(req.state, req.memberId)
    if (!item) {
      log('connect_complete', { code: 'state_invalid' })
      return err('state_invalid')
    }
    const result = await completeSignIn(this.#returnHost(item.accountId), item, { code: req.code, iss: back.iss })
    log('connect_complete', { accountId: item.accountId, memberId: item.memberId, code: result.ok ? 'ok' : result.error.code })
    return result
  }

  protected async failConnection(req: { state: string; memberId: string; iss?: unknown }): Promise<HubResult<{ accountId: string | null }>> {
    const back = this.#connectReturn(req)
    if (!back) return err('invalid_args', 'return')
    const item = await this.#takeConnection(req.state, req.memberId)
    if (!item) {
      log('connect_complete', { code: 'state_invalid' })
      return ok({ accountId: null })
    }
    return failSignIn(this.#returnHost(item.accountId), item, back.iss)
  }

  // ======================================================================================================
  // Stage 1 M4-R1: a connection's record (v3) and connectionCall. The record's rules are connections/record.ts's;
  // each method below reads and writes it with no await between the read and the put.
  // ======================================================================================================

  /**
   * The stored v4 record or tombstone for this account, or null (none, or a v1 or v2 record: refused by the callers).
   * Throws when this object holds another account's connection: a request for one account never reads, let alone
   * replaces, another's record (the handler answers `internal`).
   */
  #stored(accountId: string): StoredConnection | null {
    const held = this.d.store.get<unknown>(RECORD)
    if (!isStoredConnection(held)) return null
    // A version 3 record reads as version 4 (record.ts `upgraded`); the next write stores it as 4.
    const raw = upgraded(held)
    if (raw.accountId !== accountId) {
      log('hub_internal', { accountId, code: 'account_mismatch' })
      throw new Error("another account's connection record")
    }
    // A record written before the Admin's hand-off went still holds its right; dropped on read, so the strict check on
    // the next write passes. The record schema no longer has the key.
    if (!raw.removed && 'adminMaySignIn' in raw) {
      const { adminMaySignIn: _old, ...rest } = raw as ConnectionRecord & { adminMaySignIn?: unknown }
      return rest
    }
    return raw
  }

  /** The live record (not a tombstone), or null. */
  #connection(accountId: string): ConnectionRecord | null {
    const s = this.#stored(accountId)
    return s && !s.removed ? s : null
  }

  /**
   * The only write of a v3 record: whole, checked (its shape and caps, and the change from what is stored: record.ts
   * `checkTransition`), one put, with where each policy change landed stamped (`withRevs`). Throws on a record that
   * fails either check. Answers the record as stored.
   */
  #putConnection<T extends StoredConnection>(next: T): T {
    const prev = this.d.store.get<unknown>(RECORD)
    const r = withRevs(prev, next)
    const c = checkRecord(r)
    const t = checkTransition(prev, r)
    if (!c.ok || !t.ok) {
      log('hub_internal', { accountId: r.accountId, code: 'connection_record_refused' })
      throw new Error('a connection record failed its check')
    }
    this.d.store.put(RECORD, r)
    return r
  }

  /** The DNS half of the address check; absent, every name is refused (fail closed). */
  #resolvePublic(): ResolvePublic {
    return this.d.resolvePublic ?? (async () => false)
  }

  /** Whether this object holds a v1 or v2 record (a connection never takes its place). */
  #holdsOtherRecord(): boolean {
    const raw = this.d.store.get<unknown>(RECORD)
    return raw !== undefined && !isStoredConnection(raw)
  }

  /**
   * Route 161's object half: a new record (untrusted, no credential, the first generation after any tombstone, removed
   * or abandoned, so every confirm, approval and pinned write of the old one stays void). The same request on a record
   * that already exists answers it again (so a prepare that crashed before its index write can be retried); another
   * request (another binding, or another owner) is refused, unless it is a `rebind` (`#rebind`). `personal`: the
   * preparing member is its `owner`.
   */
  async prepareConnection(req: { accountId: string; slug: string; binding: ConnectionBindingInput; memberId: string; personal?: boolean; rebind?: { generation: number } }): Promise<HubResult<{ view: ConnectionView; fresh: boolean }>> {
    if (typeof req !== 'object' || req === null || !isConnectionAccount(req.accountId) || req.accountId !== `mcp:${req.slug}`) return err('invalid_args', 'accountId')
    if (typeof req.memberId !== 'string' || req.memberId.length === 0) return err('invalid_args')
    if (req.personal !== undefined && typeof req.personal !== 'boolean') return err('invalid_args', 'personal')
    if (this.#holdsOtherRecord()) return err('invalid_args', 'account')
    const owner = req.personal === true ? req.memberId : undefined
    const stored = this.#stored(req.accountId)
    if (req.rebind !== undefined) return this.#rebind(req.accountId, stored && !stored.removed ? stored : null, bindingOf(req.binding), owner, req.rebind.generation)
    if (stored && !stored.removed) {
      const asked = bindingOf(req.binding)
      const same = sameBinding(stored.binding, asked) && JSON.stringify(stored.binding.settings) === JSON.stringify(asked.settings) && stored.owner === owner
      return same ? ok({ view: viewOf(stored), fresh: false }) : err('invalid_args', 'exists')
    }
    const r = preparedRecord({ slug: req.slug, input: req.binding, memberId: req.memberId, nowMs: this.d.now(), after: stored, ...(owner !== undefined ? { owner } : {}) })
    this.#putConnection(r)
    return ok({ view: viewOf(r), fresh: true })
  }

  /**
   * New sign-in details for a sign-in connection whose metadata changed, or an API key in place of a sign-in that holds no
   * working login: the same endpoint, settings and owner, at the generation the Admin reviewed. The record moves to a new generation with every credential dropped (record.ts
   * `rebound`), so a sign-in started or a write approved under the old details never goes; the tools keep their modes. Its index
   * entry stays (the record stays listed, as after a disconnect). What it held is revoked at the old details where it
   * can be, as a disconnect does (best effort: a failure is logged, the move stands). The same details answer the record
   * as it is.
   */
  async #rebind(accountId: string, stored: ConnectionRecord | null, asked: ConnectionBinding, owner: string | undefined, generation: number): Promise<HubResult<{ view: ConnectionView; fresh: boolean }>> {
    if (stored === null) return err('unknown_tool')
    if (stored.generation !== generation) return err('connect_stale', 'generation')
    const from = stored.binding
    // A key that never worked (still waiting for one) may go back to the sign-in it came from, so a refused key on a
    // sign-in that moved to "Use an API key instead" never strands it on the key path. A key that works never moves.
    const back = from.path === 'key' && asked.path === 'signin' && stored.state === 'waiting_key'
    if (from.transport !== 'https' || asked.transport !== 'https' || (from.path !== 'signin' && !back)) return err('invalid_args', 'rebind')
    if (asked.destinations === null || from.destinations === null || asked.destinations.mcp !== from.destinations.mcp || JSON.stringify(asked.settings) !== JSON.stringify(from.settings) || stored.owner !== owner) return err('invalid_args', 'rebind')
    // The way back keeps the sign-in addresses the key binding held (the dialog sends them as they are): a key that never
    // had a sign-in, or new addresses, can't come in this way.
    if (back && (!sameDestinations(from.destinations, asked.destinations) || from.destinations.issuer === null || from.destinations.authorize === null || from.destinations.token === null)) return err('invalid_args', 'rebind')
    // A sign-in that holds no working login may move to an API key at the same endpoint (Use an API key instead), unless
    // its workspace is pinned or its manifest pins OAuth workspace/scopes (Slack, Xero): a working login is never dropped this way.
    if (asked.path !== 'signin') {
      if (asked.path !== 'key' || (stored.state !== 'waiting_signin' && stored.state !== 'sign_in_again') || stored.workspace !== undefined || requiresSignIn(manifestFor(from.destinations.mcp, await loadManifests()))) {
        return err('invalid_args', 'rebind')
      }
    }
    const next = rebound(stored, asked)
    if (next === stored) return ok({ view: viewOf(next), fresh: false })
    this.#putConnection(next)
    const captured = { key: stored.key, client: stored.client, token: stored.token, refresh: stored.refresh }
    if (Object.values(captured).some(e => e !== null)) await this.#revokeCaptured(accountId, stored, captured)
    return ok({ view: viewOf(next), fresh: false })
  }

  /**
   * A prepare's index write succeeded: marked here, in this record's generation. From then on no prepare the cap refused
   * may abandon it. False when the record is gone or another generation (the caller unlists and answers stale).
   */
  async markListed(accountId: string, generation: number): Promise<HubResult<{ listed: boolean }>> {
    const r = this.#connection(accountId)
    if (!r || r.generation !== generation) return ok({ listed: false })
    if (!r.listed) this.#putConnection({ ...r, listed: true })
    return ok({ listed: true })
  }

  /**
   * A prepare the index refused (the cap): tombstoned as abandoned, only while it is that generation, still unlisted
   * (no prepare that joined it has listed it) and holds nothing.
   */
  async abandonConnection(accountId: string, generation: number): Promise<HubResult<{ abandoned: boolean }>> {
    const r = this.#connection(accountId)
    if (!r || r.generation !== generation || r.listed || r.key || r.client || r.token || r.refresh) return ok({ abandoned: false })
    this.#putConnection(tombstoneOf(r, 'abandoned', this.d.now(), true))
    return ok({ abandoned: true })
  }

  /** Route 162's object half. A personal connection answers its owner only; to anyone else it is not there. */
  async getConnection(accountId: string, as?: string): Promise<HubResult<ConnectionView>> {
    const r = this.#connection(accountId)
    return r && mayUse(r, as) ? ok(viewOf(r)) : err('unknown_tool')
  }

  /** The sync's read: each tool at the level the lists show (`judgedAs`), so the product's copy never counts a tool that spends as a read. */
  async connectionSummary(accountId: string): Promise<HubResult<ConnectionSummary>> {
    const manifests = await loadManifests()
    const r = judgedAs(this.#connection(accountId), manifests)
    return r ? ok(summaryOf(r)) : err('unknown_tool')
  }

  /** Route 163's object half: against the `policyRev` the caller last read; any change bumps it. A personal one: its owner only. */
  async updateConnection(req: { accountId: string; ifRev: number; settings?: Record<string, string>; as?: string }): Promise<HubResult<ConnectionView>> {
    if (typeof req !== 'object' || req === null) return err('invalid_args')
    const r = this.#connection(req.accountId)
    if (!r || !mayUse(r, req.as)) return err('unknown_tool')
    if (r.policyRev !== req.ifRev) return err('connect_stale', 'ifRev')
    // A built connector has no known-server settings (prepare refuses them too, gateway.ts): none are taken later either.
    if (r.binding.transport === 'connector' && req.settings !== undefined && Object.keys(req.settings).length > 0) return err('invalid_args', 'settings')
    const next = withPolicy(r, req.settings !== undefined ? { settings: req.settings } : {})
    if (next !== r) this.#putConnection(next)
    return ok(viewOf(next))
  }

  /**
   * Route 171's object half: in one synchronous step the record becomes a tombstone (a new generation and policy
   * revision, so every call in flight stops at its next check; no credential). Then what it held is revoked where it can
   * be (the `revoke` hook), and the outcome noted on the tombstone if it's still the same one. A slug never prepared
   * is left as it is (generation 0, nothing written). Removing a removed connection changes nothing.
   */
  async removeConnection(accountId: string): Promise<HubResult<{ revoked: boolean; generation: number }>> {
    if (!isConnectionAccount(accountId)) return err('invalid_args', 'accountId')
    if (this.#holdsOtherRecord()) return err('invalid_args', 'account')
    const stored = this.#stored(accountId)
    // Never prepared: nothing to remove, and the slug stays free (generation 0 tells the gateway so).
    if (!stored) return ok({ revoked: true, generation: 0 })
    if (stored.removed && stored.reason === 'removed') return ok({ revoked: stored.revoked, generation: stored.generation })
    if (stored.removed) {
      // An abandoned prepare (never listed, nothing held): removed for good now.
      const t: ConnectionTombstone = { ...stored, reason: 'removed', generation: stored.generation + 1, policyRev: stored.policyRev + 1, removedAtMs: this.d.now() }
      this.#putConnection(t)
      return ok({ revoked: t.revoked, generation: t.generation })
    }
    const captured = { key: stored.key, client: stored.client, token: stored.token, refresh: stored.refresh }
    const held = Object.values(captured).some(e => e !== null)
    const t: ConnectionTombstone = tombstoneOf(stored, 'removed', this.d.now(), !held)
    this.#putConnection(t)
    try {
      await this.d.alarm.delete()
    } catch {
      log('hub_internal', { accountId, code: 'alarm_op', generation: t.generation })
    }
    if (!held) return ok({ revoked: true, generation: t.generation })
    const revoked = await this.#revokeCaptured(accountId, stored, captured)
    const now = this.#stored(accountId)
    if (now?.removed && now.generation === t.generation) this.#putConnection({ ...now, revoked })
    return ok({ revoked, generation: t.generation })
  }

  async #revokeCaptured(accountId: string, r: ConnectionRecord, captured: { key: Envelope | null; client: Envelope | null; token: Envelope | null; refresh: Envelope | null }): Promise<boolean> {
    try {
      const revoked = await (this.d.connectionHooks ?? defaultConnectionHooks).revoke({
        accountId,
        binding: r.binding,
        captured,
        keyring: () => this.d.keyring(),
        send: guardedSender({ destinations: () => r.binding.destinations, upstream: () => this.d.upstream(), resolvePublic: this.#resolvePublic(), bound: true }),
        resolvePublic: this.#resolvePublic(),
      })
      if (!revoked) log('revoke_failed', { accountId, generation: r.generation })
      return revoked
    } catch {
      log('revoke_failed', { accountId, generation: r.generation })
      return false
    }
  }

  /** Disconnect (route 72) on a connection: every credential dropped, a new generation, back to waiting for one. Only its owner's, for a personal one. */
  protected async disconnectConnection(accountId: string, as?: string): Promise<HubResult<{ generation: number; revoked: boolean }>> {
    const r = this.#connection(accountId)
    if (!r || !mayUse(r, as)) return err('unknown_tool')
    const captured = { key: r.key, client: r.client, token: r.token, refresh: r.refresh }
    const next = withoutCredential(r)
    this.#putConnection(next)
    const held = Object.values(captured).some(e => e !== null)
    return ok({ generation: next.generation, revoked: held ? await this.#revokeCaptured(accountId, r, captured) : true })
  }

  /** Pause (route 71) on a connection: a policy change, so `policyRev` rises and any call in flight stops. Only its owner's, for a personal one. */
  protected async pauseConnection(accountId: string, paused: boolean, as?: string): Promise<HubResult<{ paused: boolean }>> {
    const r = this.#connection(accountId)
    if (!r || !mayUse(r, as)) return err('unknown_tool')
    const next = withPolicy(r, { paused })
    if (next !== r) this.#putConnection(next)
    return ok({ paused })
  }

  /** Key rotation on a connection: each envelope re-sealed if it is still the one opened. Not a credential change. */
  protected async reencryptConnection(accountId: string): Promise<HubResult<{ kid: string; changed: boolean }>> {
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')
    if (!this.#stored(accountId)) return ok({ kid: ring.ring.current, changed: false })
    let changed = false
    for (const field of ['key', 'client', 'token', 'refresh'] as const) {
      const r = this.#connection(accountId)
      if (!r) break
      const before = r[field]
      if (!before || before.kid === ring.ring.current) continue
      const opened = await open(ring.ring, accountId, field, before)
      if (!opened.ok) {
        log(opened.reason === 'key_missing' ? 'signin_key_missing' : 'hub_internal', { accountId, kid: before.kid, code: 'key_unavailable' })
        return err('key_unavailable')
      }
      const resealed = await seal(ring.ring, accountId, field, opened.plaintext)
      const now = this.#connection(accountId)
      if (!now || !sameEnvelope(now[field], before)) {
        log('signin_grant_discarded', { accountId, kid: resealed.kid })
        continue
      }
      this.#putConnection({ ...now, [field]: resealed })
      log('signin_reencrypt', { accountId, kid: resealed.kid, generation: now.generation })
      changed = true
    }
    const after = this.#connection(accountId)
    const envelopes = after ? [after.key, after.client, after.token, after.refresh] : []
    const stale = envelopes.find(e => e && e.kid !== ring.ring.current)
    return ok({ kid: stale?.kid ?? ring.ring.current, changed })
  }

  /** A personal connection someone other than `as` asked about: answered as if it weren't there. */
  protected connectionHiddenFrom(accountId: string, as: string | undefined): boolean {
    const r = this.#connection(accountId)
    return r !== null && !mayUse(r, as)
  }

  /** A connection's AccountStatus: its state in H0's four words, and `kind: 'mcp_runtime'`. */
  protected connectionStatus(accountId: string): HubResult<AccountStatus> {
    if (this.#holdsOtherRecord()) return err('internal')
    const s = this.#stored(accountId)
    const base: AccountStatus = {
      accountId, state: 'empty', kid: null, expiresAt: null, scopes: [], lastError: null, paused: false, kind: 'mcp_runtime', connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: false,
    }
    if (!s) return ok(base)
    if (s.removed) return ok({ ...base, state: 'disconnected', revokeFailedAt: s.revoked ? null : instant(s.removedAtMs) })
    const STATE: Record<ConnectionState, SignInState> = { waiting_signin: 'empty', waiting_key: 'empty', needs_review: 'active', live: 'active', unavailable: 'active', sign_in_again: 'failed', needs_key: 'failed' }
    return ok({
      ...base,
      state: STATE[s.state],
      kid: (s.key ?? s.token ?? s.refresh ?? s.client)?.kid ?? null,
      lastError: s.lastError ? { code: s.lastError.code, at: instant(s.lastError.atMs) } : null,
      paused: s.paused,
      connectedBy: s.preparedBy,
      // The current login's start (record.ts `signedInAtMs`): a disconnect then a sign-in moves it; before any, the prepare.
      connectedAt: instant(connectTimeOf(s)),
      needsReconnect: s.state === 'sign_in_again' || s.state === 'needs_key',
    })
  }

  // ---------- open-tools T3b: the brand's Slack connection (connectors/slack/connection.ts) ----------

  /**
   * The live record when this connection is bound to Slack's endpoint, else null (none, a tombstone, another server). A
   * personal connection is never the brand's Slack: its sign-in is one person's, so the brand's notices and posts never
   * go out on it.
   */
  protected slackRecord(accountId: string): ConnectionRecord | null {
    if (!isConnectionAccount(accountId) || this.#holdsOtherRecord()) return null
    const r = this.#connection(accountId)
    return r !== null && r.owner === undefined && isSlackConnection(r) ? r : null
  }

  /**
   * The Slack connection's `Authorization` value for Slack's Web API (connectors/slack/web.ts), through the same
   * `credentialFor` a call uses (renewed first when due). Lives in locals only: never logged, stored or answered.
   */
  protected async slackAuthorization(r: ConnectionRecord): Promise<HubResult<string>> {
    const host = this.#callHost(r.accountId)
    const c = await host.hooks.credentialFor({
      record: r,
      request: { kind: 'list' },
      keyring: host.keyring,
      nowMs: host.now(),
      read: host.read,
      send: guardedSender({ destinations: () => host.read()?.binding.destinations ?? null, upstream: host.upstream, resolvePublic: host.resolvePublic, bound: true }),
      update: change => this.#update(r.accountId, change),
      renewal: host.renewal,
    })
    return c.ok ? ok(c.value.credential.value) : c
  }

  /** The status of a connection bound to Slack's endpoint (ConnectGateway.listAccounts); null for any other connection. */
  async slackStatus(accountId: string): Promise<HubResult<AccountStatus | null>> {
    if (!isConnectionAccount(accountId)) return err('invalid_args', 'accountId')
    return this.slackRecord(accountId) === null ? ok(null) : this.connectionStatus(accountId)
  }

  /** What connectionCall gets from this object (connections/call.ts). */
  /**
   * One synchronous re-read, check and put. `call`: a call's write (afterCall), held to the whole call fence, pause
   * included. `op`: an operation on the record (objectOps), held to the record's half only, so it works while paused.
   */
  #commit(accountId: string, fence: Fence, change: (r: ConnectionRecord) => ConnectionRecord, kind: 'call' | 'op'): ConnectionRecord | null {
    const r = this.#connection(accountId)
    if ((kind === 'call' ? stopCode(r, fence) : changeCode(r, fence)) !== null) return null
    return this.#putConnection(change(r!))
  }

  /** One synchronous re-read, change and put; the change's own rule decides (null: nothing written). */
  #update(accountId: string, change: (r: ConnectionRecord) => ConnectionRecord | null): ConnectionRecord | null {
    const r = this.#connection(accountId)
    if (!r) return null
    const next = change(r)
    if (next === null) return null
    return this.#putConnection(next)
  }

  #callHost(accountId: string): CallHost {
    return {
      accountId,
      read: () => this.#connection(accountId),
      commit: (fence, change) => this.#commit(accountId, fence, change, 'call'),
      update: change => this.#update(accountId, change),
      now: () => this.d.now(),
      upstream: () => this.d.upstream(),
      resolvePublic: this.#resolvePublic(),
      keyring: () => this.d.keyring(),
      eras: this.eras,
      renewal: this.renewal,
      hooks: this.d.connectionHooks ?? defaultConnectionHooks,
      ...(this.d.connectors ? { connectors: this.d.connectors } : {}),
      ...(this.d.callTimeoutMs !== undefined ? { timeoutMs: this.d.callTimeoutMs } : {}),
      ...(this.d.policies ? { policies: this.d.policies } : {}),
    }
  }

  /** The one call into a connection: connections/call.ts over this object's record. */
  async connectionCall(accountId: string, req: ConnectionCallRequest): Promise<CallResult> {
    if (!isConnectionAccount(accountId)) return { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: accountId' }, sent: 'no' }
    if (typeof req !== 'object' || req === null || !['list', 'read', 'write'].includes((req as { kind?: unknown }).kind as string)) {
      return { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' }, sent: 'no' }
    }
    return runConnectionCall(this.#callHost(accountId), req)
  }

  /**
   * An operation a later package runs inside this object (connections/hooks.ts `objectOps`); `not_built` until one does.
   * `as`: the member it acts for (a run's acting member, or the Admin who manages). Every operation (a list, a read, a
   * write, a confirm, a sign-in, a key, a trust flip, a check) on a personal connection runs only for its owner; to
   * anyone else, a system routine's run included, the connection is not there (`unknown_tool`), before the operation
   * runs. The operation's own calls check it again at their start (call.ts).
   */
  async connectionOp(accountId: string, op: string, req: unknown, as?: string): Promise<HubResult<unknown>> {
    if (!isConnectionAccount(accountId) || typeof op !== 'string') return err('invalid_args')
    if (as !== undefined && typeof as !== 'string') return err('invalid_args', 'as')
    const ops = this.d.objectOps ?? defaultObjectOps
    const fn = Object.hasOwn(ops, op) ? ops[op] : undefined
    if (!fn) return err('not_built', /^[a-zA-Z]{1,40}$/.test(op) ? op : undefined)
    // Unusable until its prepare listed it (#733): no credential or trust lands on a record the index can't see.
    const r = this.#connection(accountId)
    if (!r || !mayUse(r, as)) return err('unknown_tool')
    if (!r.listed) return err('not_configured', 'unlisted')
    const host = this.#callHost(accountId)
    return fn({
      accountId,
      ...(as !== undefined ? { as } : {}),
      read: host.read,
      commit: (fence, change) => this.#commit(accountId, fence, change, 'op'),
      now: host.now,
      keyring: host.keyring,
      // The record's destinations as they are at each send (a rebind between two sends narrows the next one).
      send: guardedSender({ destinations: () => this.#connection(accountId)?.binding.destinations ?? null, upstream: host.upstream, resolvePublic: host.resolvePublic, bound: true }),
      resolvePublic: host.resolvePublic,
      // A bound sender whose one `mcp` address is the endpoint a call asks, with a known server's `plain_tools`
      // query (settings.ts, call.ts: the check, a list and a call ask the same URL, #790). Every other rule is the bound one's.
      endpointSend: guardedSender({
        destinations: () => {
          const r = this.#connection(accountId)
          const d = r?.binding.destinations
          if (!r || !d) return null
          const mcp = endpointWithSettings(d.mcp, r.binding.settings)
          return mcp === null ? null : { ...d, mcp }
        },
        upstream: host.upstream,
        resolvePublic: host.resolvePublic,
        bound: true,
      }),
      call: req2 => runConnectionCall(host, req2),
      // A built connector's own check with a candidate key, over this deployment's loader (never a caller's).
      connectorCheck: async (key, lastCheck) => {
        const r = this.#connection(accountId)
        const transport = this.d.connectors
        const connector = r !== null && r.binding.connector !== null && transport ? transport.find(r.binding.connector) : null
        if (r === null || !transport || connector === null) return null
        return transport.call({ connector, accountId, generation: r.generation, key, upstream: await this.d.upstream(), resolvePublic: this.#resolvePublic(), lastCheck }, { kind: 'check' })
      },
      // A sign-in's pending item (swept by this object's alarm), its randomness, the return address.
      pending: {
        put: async (key, data, ttlMs) => {
          const put = await this.putPending(key, data, ttlMs)
          if (put.ok) await this.ensureSweepAlarm(accountId)
          return put
        },
      },
      random: this.random(),
      connectReturn: () => this.d.connectReturn?.() ?? null,
      ...(this.d.providerProfiles !== undefined ? { providerProfiles: this.d.providerProfiles } : {}),
      ...(this.d.policies ? { policies: this.d.policies } : {}),
    }, req)
  }

  // ---------- the `__connections__` object (connections/index.ts); signin.ts lets only that object call these ----------

  async indexAdd(entry: { accountId: string; slug: string; generation: number }): Promise<HubResult<IndexAdd>> {
    if (typeof entry !== 'object' || entry === null || !isConnectionAccount(entry.accountId) || entry.accountId !== `mcp:${entry.slug}` || !Number.isSafeInteger(entry.generation) || entry.generation < 1) return err('invalid_args')
    return ok(indexAdd(this.d.store, { accountId: entry.accountId, slug: entry.slug, generation: entry.generation }, this.d.now()))
  }

  async indexRemove(accountId: string, upTo: number | null): Promise<HubResult<{ removed: boolean }>> {
    if (!isConnectionAccount(accountId) || (upTo !== null && !Number.isSafeInteger(upTo))) return err('invalid_args')
    return ok({ removed: indexRemove(this.d.store, accountId, upTo) })
  }

  async indexList(): Promise<HubResult<IndexEntry[]>> {
    return ok(indexList(this.d.store))
  }
}
