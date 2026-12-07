// SignInCore, part 3 of 4: the OAuth connect, the OAuth disconnect and the MCP proxy. core.ts is the entry.
import type { ConnectionActorKind, HubErrorCode, HubResult } from '../index/contract'
import type { McpConnectorModule, McpToolResult } from '../registry/registry'
import { requestedScopes } from '../registry/registry'
import { LEGACY_PINNED, reviewedCall } from '../connectors/mcp/reviewed-call'
import { authorizeUrl, challengeFor, discover, exchangeCode, newState, newVerifier, pinnedEndpoints, register, revokeToken, stateAccount, STATE_TTL_MS, type Endpoints } from '../oauth/protocol'
import { err, ok } from '../index/errors'
import { ConnectionActorKindSchema } from '../index/schemas'
import { returnAddresses, returnAddressFor } from '../oauth/flow'
import { log } from '../index/log'
import { open, seal } from '../crypto/envelope'
import type { KeyRing } from '../crypto/keyring'
import { isConnectionAccount, EXPIRY_MARGIN_MS, refreshDueAt, scopesCovered, usableMcp, UPSTREAM_TOOL, describeMcpScopes, type SignInRecord, type ConnectItem, type McpCallRequest, type Acquired } from './core-shared'
import { SignInCoreConnections } from './core-connections'

export class SignInCoreMcp extends SignInCoreConnections {
  // ---------- connect ----------

  /**
   * Connect start (section 5). Writes a pending item, never the record, except a dynamic client's registration. The
   * return address is the hub's own for who acts (oauth/flow.ts `returnAddressFor`), as a connection's sign-in does, so
   * the person comes back to the host they started on.
   */
  async beginConnect(req: { accountId: string; memberId: string; actorKind: ConnectionActorKind }): Promise<HubResult<{ authorizeUrl: string; expiresAtMs: number }>> {
    if (typeof req !== 'object' || req === null || typeof req.accountId !== 'string' || typeof req.memberId !== 'string' || req.memberId.length === 0) {
      return err('invalid_args')
    }
    const kind = ConnectionActorKindSchema.safeParse(req.actorKind)
    if (!kind.success) return err('invalid_args', 'actorKind')
    const { accountId, memberId } = req
    // A connection's sign-in is M4-O1a's (connections/hooks.ts), never this flow.
    if (isConnectionAccount(accountId)) return err('not_configured')
    if ((await this.kind(accountId)) !== 'oauth_mcp') return err('not_configured')
    const p = await this.provider(accountId)
    if (!p) return err('not_configured')
    const r0 = this.mcpRecord(accountId)
    if (!r0) return err('internal')
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')
    const c = p.connector
    const back = this.d.connectReturn?.() ?? { inhouse: null, brand: null }
    const redirectUri = returnAddressFor(kind.data, back)
    if (redirectUri === null) return err('not_configured', 'return_address')

    let endpoints: Endpoints
    let clientId: string
    if (c.client === 'preregistered') {
      if (!p.clientConfig.clientId) return err('not_configured')
      endpoints = pinnedEndpoints(c)
      clientId = p.clientConfig.clientId
    } else {
      const upstream = await this.d.upstream()
      const found = await discover(upstream, c)
      if (!found.ok) return err(found.code)
      endpoints = found.endpoints
      let client = await this.clientCreds(accountId, ring.ring, p, r0)
      if (!client || (client.expiresAtMs !== null && this.d.now() >= client.expiresAtMs - EXPIRY_MARGIN_MS)) {
        // Both return addresses, so the client serves whoever starts next.
        const addresses = returnAddresses(back)
        const reg = await register(upstream, c, endpoints, [...new Set([addresses.inhouse, addresses.brand])].filter((u): u is string => u !== null))
        if (!reg.ok) return err(reg.code)
        client = reg.client
        const sealed = await seal(ring.ring, accountId, 'client', JSON.stringify(client))
        // Not a token: no generation check. The record is re-read and written whole in one put.
        const now = this.mcpRecord(accountId)
        if (!now) return err('internal')
        this.write({ ...now, client: sealed, endpoints })
      } else if (JSON.stringify(r0.endpoints) !== JSON.stringify(endpoints)) {
        const now = this.mcpRecord(accountId)
        if (!now) return err('internal')
        this.write({ ...now, endpoints })
      }
      clientId = client.clientId
    }

    const scopes = requestedScopes(c, p.clientConfig)
    const random = this.random()
    const verifier = newVerifier(random)
    const challenge = await challengeFor(verifier)
    const state = newState(accountId, random)
    const pkce = await seal(ring.ring, accountId, 'pkce', verifier)
    const epochAtStart = (this.read()?.connectEpoch ?? 0)
    const item: ConnectItem = {
      v: 1,
      accountId,
      memberId,
      pkce,
      scopes,
      redirectUri,
      resource: c.mcp.resource,
      epochAtStart,
      startedAtMs: this.d.now(),
    }
    const put = await this.putPending(state, item, STATE_TTL_MS)
    if (!put.ok) return put
    // H0 sweeps pending items only in alarm(); a non-rotating account never sets one otherwise.
    await this.ensureSweepAlarm(accountId)
    const url = authorizeUrl(c, endpoints, { clientId, redirectUri, scopes, state, challenge, teamId: p.clientConfig.teamId })
    log('connect_start', { accountId, memberId })
    return ok({ authorizeUrl: url, expiresAtMs: put.value.expiresAtMs })
  }

  /** Takes a connect's pending item: one use, the member who started it only. */
  async #takeConnect(state: string, memberId: string): Promise<ConnectItem | null> {
    if (typeof state !== 'string' || state.length === 0 || typeof memberId !== 'string') return null
    const taken = await this.takePending(state)
    const item = taken.ok ? (taken.value as ConnectItem | null) : null
    if (!item || typeof item !== 'object' || item.v !== 1 || typeof item.accountId !== 'string') return null
    if (stateAccount(state) !== item.accountId) return null
    // Consumed before this check, so another member's state is spent too.
    if (item.memberId !== memberId) return null
    return item
  }

  /** The callback (section 5, steps 2 to 10). A connection's state goes to its own leg. */
  async completeConnect(req: { state: string; code: string; memberId: string; actorKind?: unknown; iss?: unknown }): Promise<HubResult<{ accountId: string }>> {
    if (typeof req !== 'object' || req === null || typeof req.code !== 'string' || req.code.length === 0) return err('invalid_args')
    if (typeof req.state === 'string' && isConnectionAccount(stateAccount(req.state))) return this.completeConnection(req)
    // Checked before the take, so a call with no known kind never spends the state.
    if (!ConnectionActorKindSchema.safeParse(req.actorKind).success) return err('invalid_args', 'return')
    const item = await this.#takeConnect(req.state, req.memberId)
    if (!item) {
      log('connect_complete', { code: 'state_invalid' })
      return err('state_invalid')
    }
    const result = await this.#complete(item, req.code)
    log('connect_complete', { accountId: item.accountId, memberId: item.memberId, code: result.ok ? 'ok' : result.error.code })
    return result
  }

  async #complete(item: ConnectItem, code: string): Promise<HubResult<{ accountId: string }>> {
    const accountId = item.accountId
    const p = await this.provider(accountId)
    if (!p) return err('not_configured')
    const r0 = this.mcpRecord(accountId)
    if (!r0) return err('internal')
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')
    const verifier = await open(ring.ring, accountId, 'pkce', item.pkce)
    if (!verifier.ok) return err('key_unavailable')
    const client = await this.clientCreds(accountId, ring.ring, p, r0)
    const endpoints = this.endpoints(p, r0)
    if (!client || !endpoints) return err('not_configured')

    const upstream = await this.d.upstream()
    const exchanged = await exchangeCode(upstream, p.connector, endpoints, client, { code, verifier: verifier.plaintext, redirectUri: item.redirectUri })
    if (!exchanged.ok) {
      this.#noteError(accountId, exchanged.code)
      return err(exchanged.code, undefined, exchanged.retryAfterMs)
    }
    const t = exchanged.tokens

    // Workspace, then Slack's exact scope rule (generic OAuth treats absent scope as asked and accepts a superset, N41/F4).
    const grantedScopes = p.connector.profile === 'slack' ? t.scopes : (t.scopes ?? item.scopes)
    let failed: { code: HubErrorCode; detail?: string } | null = null
    if (p.connector.profile === 'slack' && t.teamId !== p.clientConfig.teamId) failed = { code: 'workspace_mismatch' }
    else if (!grantedScopes || !scopesCovered(p.connector.profile, grantedScopes, item.scopes)) failed = { code: 'scope_mismatch', detail: describeMcpScopes(grantedScopes ?? [], item.scopes) }
    if (failed) {
      const g0 = this.read()?.generation
      if (await this.isLive(accountId, ring.ring, t.accessToken)) {
        // A cumulative grant handed back the very token we use: record what it now carries, revoke nothing. Written
        // only if the record didn't move during the comparison (a reconnect with another token wins).
        const now = this.read()
        if (now && now.accountId === accountId && now.kind === 'oauth_mcp' && now.generation === g0) {
          const scopes = failed.code === 'scope_mismatch' && t.scopes ? t.scopes : now.scopes
          this.write({ ...now, scopes, lastError: { code: failed.code, atMs: this.d.now() } })
        } else {
          await this.revokeUnlessLive(accountId, ring.ring, p, r0, client, t.accessToken)
        }
      } else {
        this.#noteError(accountId, failed.code)
        await this.revokeUnlessLive(accountId, ring.ring, p, r0, client, t.accessToken)
      }
      return err(failed.code, failed.detail)
    }

    const token = await seal(ring.ring, accountId, 'token', t.accessToken)
    const refresh = t.refreshToken ? await seal(ring.ring, accountId, 'refresh', t.refreshToken) : null
    // The live-token comparison needs an await, so it's taken against a record and the write happens only if that same
    // generation is still stored when the connect-only check passes (a refresh in between re-runs it once).
    for (let attempt = 0; attempt < 2; attempt++) {
      const seen = this.read()
      const same = await this.isLive(accountId, ring.ring, t.accessToken)
      const cur = this.connectCurrent(accountId, item.epochAtStart)
      if (!cur) {
        if (!same) await this.revokeUnlessLive(accountId, ring.ring, p, r0, client, t.accessToken)
        return err('connect_stale')
      }
      if ((seen?.generation ?? 0) !== cur.generation) continue
      const nowMs = this.d.now()
      const meta = {
        connectEpoch: (cur.connectEpoch ?? 0) + 1,
        connectedBy: item.memberId,
        connectedAtMs: nowMs,
        workspace: t.teamId,
        scopes: grantedScopes!,
        failures: 0,
        lastError: null,
        revokeFailedAtMs: null,
      }
      if (same && cur.state === 'active') {
        // The provider returned the token we already hold: a metadata refresh. Token, refresh, generation unchanged.
        this.write({ ...cur, ...meta })
        return ok({ accountId })
      }
      const replaced = cur.token
      const next: SignInRecord = {
        ...cur,
        ...meta,
        v: 2,
        kind: 'oauth_mcp',
        state: 'active',
        generation: cur.generation + 1,
        token,
        refresh,
        obtainedAtMs: nowMs,
        expiresAtMs: t.expiresInS !== null ? nowMs + t.expiresInS * 1000 : null,
        refreshUnclear: false,
      }
      this.write(next)
      const due = refreshDueAt(next)
      if (due !== null && next.refresh) {
        try {
          await this.d.alarm.set(due)
        } catch {
          log('hub_internal', { accountId, code: 'alarm_op', generation: next.generation })
        }
      }
      // A previous, different token was replaced: revoke it after the put.
      if (replaced && !same) {
        const old = await open(ring.ring, accountId, 'token', replaced)
        if (old.ok) await this.revokeUnlessLive(accountId, ring.ring, p, next, client, old.plaintext)
      }
      return ok({ accountId })
    }
    // Two refreshes landed during this callback: treat as stale rather than loop.
    await this.revokeUnlessLive(accountId, ring.ring, p, r0, client, t.accessToken)
    return err('connect_stale')
  }

  /** `lastError` only: metadata, no token change, so no generation check. */
  #noteError(accountId: string, code: HubErrorCode): void {
    const r = this.read()
    if (!r || r.accountId !== accountId || r.kind !== 'oauth_mcp') return
    this.write({ ...r, lastError: { code, atMs: this.d.now() } })
  }

  /** The AS answered `?error=` (section 5): consume the state the same way and record `connect_refused`. */
  async failConnect(req: { state: string; memberId: string; actorKind?: unknown; iss?: unknown }): Promise<HubResult<{ accountId: string | null }>> {
    if (typeof req !== 'object' || req === null) return err('invalid_args')
    if (typeof req.state === 'string' && isConnectionAccount(stateAccount(req.state))) return this.failConnection(req)
    if (!ConnectionActorKindSchema.safeParse(req.actorKind).success) return err('invalid_args', 'return')
    const item = await this.#takeConnect(req.state, req.memberId)
    if (!item) {
      log('connect_complete', { code: 'state_invalid' })
      return ok({ accountId: null })
    }
    this.#noteError(item.accountId, 'connect_refused')
    log('connect_complete', { accountId: item.accountId, memberId: item.memberId, code: 'connect_refused' })
    return ok({ accountId: item.accountId })
  }

  /**
   * Disconnect (section 4): in one synchronous step read the record, keep its token envelope, write the disconnected
   * record with `connectEpoch + 1`. Then open the captured envelope and revoke it. Only this path revokes the stored
   * token, after deleting it.
   */
  protected async disconnectMcp(accountId: string): Promise<HubResult<{ generation: number; revoked: boolean }>> {
    const r = this.mcpRecord(accountId)
    if (!r) return err('internal')
    const captured = r.token
    const next: SignInRecord = {
      ...r,
      state: 'disconnected',
      generation: r.generation + 1,
      connectEpoch: (r.connectEpoch ?? 0) + 1,
      token: null,
      refresh: null,
      obtainedAtMs: null,
      expiresAtMs: null,
      scopes: [],
      refreshUnclear: false,
    }
    this.write(next)
    this.session = null
    try {
      await this.d.alarm.delete()
    } catch {
      log('hub_internal', { accountId, code: 'alarm_op', generation: next.generation })
    }
    if (!captured) return ok({ generation: next.generation, revoked: true })
    let revoked = false
    const p = await this.provider(accountId)
    const ring = await this.d.keyring()
    if (p && ring.ok) {
      const opened = await open(ring.ring, accountId, 'token', captured)
      const endpoints = this.endpoints(p, r)
      if (opened.ok && endpoints) {
        const client = await this.clientCreds(accountId, ring.ring, p, r)
        revoked = await revokeToken(await this.d.upstream(), p.connector, endpoints, client, opened.plaintext)
      }
    }
    if (!revoked) log('revoke_failed', { accountId, generation: next.generation })
    // Metadata after an await: written only if nothing moved the record since our disconnect.
    const now = this.read()
    if (now && now.accountId === accountId && now.generation === next.generation) {
      this.write({ ...now, revokeFailedAtMs: revoked ? null : this.d.now() })
    }
    return ok({ generation: next.generation, revoked })
  }

  // ---------- the MCP proxy ----------

  /** A usable token for an OAuth account, refreshing first when it expired and a refresh token is held. */
  protected async mcpAcquire(accountId: string, ring: KeyRing, requested: readonly string[], allowRefresh: boolean, profile: McpConnectorModule['profile']): Promise<Acquired> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = this.read()
      if (!r || r.accountId !== accountId || r.kind !== 'oauth_mcp') return { ok: false, code: 'not_configured' }
      if (r.state === 'failed') return { ok: false, code: 'credentials_rejected' }
      if (r.state !== 'active' || (!r.token && !r.refresh)) return { ok: false, code: 'not_configured' }
      if (!scopesCovered(profile, r.scopes, requested)) return { ok: false, code: 'scope_mismatch' }
      if (usableMcp(r, this.d.now(), requested, profile) && r.token) {
        const opened = await open(ring, accountId, 'token', r.token)
        if (!opened.ok) return { ok: false, code: 'key_unavailable' }
        if (opened.kid !== ring.current) await this.lazyReseal(accountId, ring, r, 'token', opened.plaintext)
        return { ok: true, token: opened.plaintext, generation: r.generation }
      }
      if (!allowRefresh || !r.refresh) return { ok: false, code: 'credentials_rejected' }
      // Backing off after a failed refresh: answer the last error, send nothing (the alarm retries on schedule).
      const notBefore = this.refreshNotBefore(r)
      if (notBefore !== null && this.d.now() < notBefore) {
        const code = r.lastError?.code ?? 'upstream_unavailable'
        return { ok: false, code, detail: undefined }
      }
      const g = await this.grant(accountId)
      if (!g.ok) return g
    }
    return { ok: false, code: 'upstream_unavailable' }
  }

  /** A second 401: rejected. The token and refresh are deleted under the generation check. */
  #mcpRejected(accountId: string, generation: number): void {
    const r = this.stillCurrent(accountId, generation)
    if (!r) return
    this.write({
      ...r,
      state: 'failed',
      generation: r.generation + 1,
      token: null,
      refresh: null,
      failures: r.failures + 1,
      lastError: { code: 'credentials_rejected', atMs: this.d.now() },
    })
    this.session = null
  }

  /**
   * One allowlisted upstream tool call (section 6). The name must be one of the connector's reviewed upstream names, so
   * a known write or an unlisted tool never reaches the upstream. One 401 doesn't kill a token: with a refresh token,
   * refresh once (if the token used is still current) and re-send once; without one, re-initialise and re-send once
   * with the same token. A second 401 is credentials_rejected.
   */
  async mcpCall(req: McpCallRequest): Promise<HubResult<McpToolResult>> {
    if (typeof req !== 'object' || req === null || typeof req.accountId !== 'string') return err('invalid_args')
    const { accountId, upstream: name, args } = req
    if (typeof name !== 'string' || !UPSTREAM_TOOL.test(name)) return err('invalid_args', 'upstream')
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return err('invalid_args', 'args')
    if (isConnectionAccount(accountId)) return err('not_configured')
    if ((await this.kind(accountId)) !== 'oauth_mcp') return err('not_configured')
    const p = await this.provider(accountId)
    if (!p) return err('not_configured')
    const c = p.connector
    const entry = c.tools.find(t => t.upstream === name)
    if (!entry) return err(c.knownWrites.includes(name) ? 'write_refused' : 'unknown_tool')
    // Defense in depth: the gateway already hides a tool whose policy is off.
    if (entry.policy !== undefined && !p.clientConfig.policies.includes(entry.policy)) return err('unknown_tool')
    const r = this.read()
    if (!r || r.accountId !== accountId || r.kind !== 'oauth_mcp') return err('not_configured')
    const requested = requestedScopes(c, p.clientConfig)
    if (r.state === 'active' && !scopesCovered(c.profile, r.scopes, requested)) return err('scope_mismatch')
    if (r.paused) return err('paused')
    const ring = await this.d.keyring()
    if (!ring.ok) return err('key_unavailable')
    const started = this.d.now()
    const endpoint = c.mcp.endpoint
    const era = LEGACY_PINNED.has(c.id) ? ('legacy' as const) : undefined

    const first = await this.mcpAcquire(accountId, ring.ring, requested, true, c.profile)
    if (!first.ok) return this.#mcpLogged(accountId, name, started, err(first.code, first.detail))
    const sdk = { upstream: await this.d.upstream(), now: () => this.d.now(), eras: this.eras }
    let out = await reviewedCall(sdk, { endpoint, token: first.token, generation: first.generation, session: this.session, name, args, era })
    if (out.kind === 'unauthorized') {
      this.session = null
      const now = this.read()
      if (now?.refresh && now.generation === first.generation) {
        // The same backoff gate as #mcpAcquire: while refreshes are backing off, a 401 sends no refresh either.
        const notBefore = this.refreshNotBefore(now)
        if (notBefore !== null && this.d.now() < notBefore) return this.#mcpLogged(accountId, name, started, err(now.lastError?.code ?? 'upstream_unavailable'))
        const g = await this.grant(accountId)
        if (!g.ok) return this.#mcpLogged(accountId, name, started, err(g.code, g.detail))
      }
      const second = await this.mcpAcquire(accountId, ring.ring, requested, false, c.profile)
      if (!second.ok) return this.#mcpLogged(accountId, name, started, err(second.code, second.detail))
      out = await reviewedCall(sdk, { endpoint, token: second.token, generation: second.generation, session: null, name, args, era })
      if (out.kind === 'unauthorized') {
        this.#mcpRejected(accountId, second.generation)
        return this.#mcpLogged(accountId, name, started, err('credentials_rejected'))
      }
    }
    if (out.kind === 'error') {
      // Whatever went wrong, a reused session isn't trusted for the next call.
      this.session = null
      return this.#mcpLogged(accountId, name, started, err(out.code, undefined, out.retryAfterMs))
    }
    // Kept only while the record still carries the generation it started under (a modern server has none).
    if (!out.session || this.read()?.generation === out.session.generation) this.session = out.session
    return this.#mcpLogged(accountId, name, started, ok(out.result), out.dropped)
  }

  #mcpLogged<T>(accountId: string, name: string, started: number, result: HubResult<T>, parts?: number): HubResult<T> {
    log('mcp_call', { accountId, upstreamTool: name, code: result.ok ? 'ok' : result.error.code, ms: this.d.now() - started, parts })
    return result
  }
}
