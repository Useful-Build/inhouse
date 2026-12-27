// Property tests and named cases for OAuth renewal (Stage 1 M4-O2, N41; connect plan section 6.4, checklist 3).
//
// Invariants proved here (plants in N53):
// 1. Over every HTTP status (0, 200..599) and every error code (known + arbitrary), ONLY an ended-grant error on a
//    non-5xx, non-429 status ends the login (`sign_in_again`, tokens dropped).
// 2. `invalid_client` (and E6 provider codes) on our ID page's client keeps the tool connected (`live`) with
//    credentials intact and reports `client_fault`. On a client we registered it ends the login and drops that
//    registration, so the next sign-in registers again; a bare 401 (no client-fault code) on one keeps both.
// 3. `invalid_grant` (and E7 provider codes, even on HTTP 200 or 401) ends the login (`sign_in_again`).
// 4. A 503, a 429 or a network outage keeps the old credential intact, backs off (honouring Retry-After), never starts
//    a new sign-in, and retries cleanly once the outage clears.
import { fc, test } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { issuerOf } from '../../test/upstreams/mcp/as'
import { listConnectionTools } from '../connections/gateway'
import { connectionReads } from '../connections/read'
import type { ConnectionRecord } from '../connections/record'
import { freshForCall, LIST_TTL } from '../connections/snapshot'
import { firstAdmin, server } from '../connections/testing/kit'
import { parseKeyRing } from '../crypto/keyring'
import { seal } from '../crypto/envelope'
import { renewed, signInCredential, type StoredClients } from './flow'
import { prep, signIn, signinDestinations, world } from './testing/flow-kit'
import {
  classifyRenewal,
  CLIENT_FAULT_ERRORS,
  ENDED_GRANT_ERRORS,
  isClientFaultError,
  isEndedGrantError,
  RATE_LIMIT_ERRORS,
  renewalBackoffMs,
  UNAVAILABLE_ERRORS,
  UNREADABLE_RENEWAL_CAP,
} from './exceptions'

const statusArb = fc.oneof(
  fc.constantFrom(0, 200, 201, 204, 302, 400, 401, 403, 404, 422, 429, 500, 502, 503, 504),
  fc.integer({ min: 200, max: 599 }),
)

const errorArb = fc.oneof(
  fc.constant(null),
  fc.constantFrom(...ENDED_GRANT_ERRORS),
  fc.constantFrom(...CLIENT_FAULT_ERRORS),
  fc.constant('invalid_client: bad secret'),
  fc.constantFrom(...RATE_LIMIT_ERRORS),
  fc.constantFrom(...UNAVAILABLE_ERRORS),
  fc.constantFrom('invalid_request', 'invalid_scope', 'access_denied', 'internal_error', 'unsupported_grant_type'),
  fc.string({ minLength: 1, maxLength: 40 }),
)

/** The renewal world's login server: our ID page's client (`cimd-only`) unless a case names the registering `std`. */
type P = 'cimd-only' | 'std'
const TOKEN = (p: P) => `/${p}/token`

async function liveStdWorld(slug = 'ren', p: P = 'cimd-only') {
  const { w, fx } = world()
  w.clock.ms = Date.UTC(2026, 10, 29, 9, 0, 0)
  fx.setClock(w.clock.ms)
  const id = await prep(w, slug, signinDestinations(p, p === 'cimd-only' ? { registration: null } : {}))
  await signIn(w, fx, id)
  const r = w.raw(id) as ConnectionRecord
  w.store(id).put('record', { ...r, state: 'live' })
  // Move past token expiry so the next call triggers renewal.
  w.clock.ms += 2 * 3600_000
  fx.setClock(w.clock.ms)
  return { w, fx, id }
}

let consoleNoise: string[] = []
beforeEach(() => {
  consoleNoise = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void consoleNoise.push(a.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void consoleNoise.push(a.map(String).join(' ')))
  vi.spyOn(console, 'debug').mockImplementation((...a: unknown[]) => void consoleNoise.push(a.map(String).join(' ')))
})
afterEach(() => vi.restoreAllMocks())

describe('property: classifyRenewal over every HTTP status and error code', () => {
  test.prop([statusArb, errorArb, fc.option(fc.integer({ min: 1_000, max: 60_000 }), { nil: undefined })], { numRuns: 500 })(
    'only an ended-grant error on a non-5xx, non-429 status ends the login',
    (status, error, retryAfterMs) => {
      const out = classifyRenewal({ status, error, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) })
      const shouldEnd = status >= 200 && status < 500 && status !== 429 && isEndedGrantError(error)
      expect(out.kind === 'ended').toBe(shouldEnd)
      // Direct assertions: invalid_client and arbitrary non-ended-grant strings never end a login.
      if (error === 'invalid_client' || !isEndedGrantError(error)) expect(out.kind).not.toBe('ended')

      if (status === 429 || (error !== null && RATE_LIMIT_ERRORS.has(error))) {
        expect(out.kind).toBe('retry')
        expect(out.code).toBe('rate_limited')
      } else if (status === 0 || status >= 500 || (error !== null && UNAVAILABLE_ERRORS.has(error))) {
        expect(out.kind).toBe('retry')
        expect(out.code).toBe('upstream_unavailable')
      } else if (shouldEnd) {
        expect(out).toEqual({ kind: 'ended', code: 'credentials_rejected' })
      } else if (isClientFaultError(error) || status === 401) {
        expect(out).toEqual({ kind: 'client_fault', code: 'client_fault' })
      } else {
        expect(out.kind).toBe('retry')
        expect(['upstream_rejected', 'upstream_unavailable']).toContain(out.code)
      }
    },
  )
})

describe('property: end-to-end renewal through SignInCore and flow.ts', () => {
  const tokenResponseArb = fc.record({
    status: fc.constantFrom(200, 400, 401, 403, 429, 500, 502, 503),
    error: fc.oneof(
      fc.constant(null),
      fc.constantFrom('invalid_grant', 'bad_refresh_token', 'TOKEN_EXPIRED', 'login_required'),
      fc.constantFrom('invalid_client', 'unauthorized_client', 'incorrect_client_credentials', 'invalid_client_id', 'invalid_client: bad'),
      fc.constantFrom('slow_down', 'temporarily_unavailable', 'server_error', 'invalid_request', 'internal_error'),
    ),
    malformed: fc.boolean(),
  })

  test.prop([tokenResponseArb, fc.constantFrom<P>('cimd-only', 'std')], { numRuns: 60 })(
    'keeps login, credentials and registration intact unless the server answered an ended-grant error, or a registered client a client-fault code',
    async ({ status, error, malformed }, p) => {
      const { w, fx, id } = await liveStdWorld('ren', p)
      const before = w.raw(id) as ConnectionRecord
      const base = fx.fetch
      w.upstream = async req => {
        if (!req.url.endsWith(TOKEN(p))) return base(req)
        if (malformed) return new Response('<html>not json</html>', { status, headers: { 'content-type': 'text/html' } })
        if (error === null) return new Response(JSON.stringify({ ok: false }), { status, headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } })
      }

      const out = await w.core(id).connectionCall(id, { kind: 'list' })
      expect(out.ok).toBe(false)
      const effectiveError = malformed ? null : error
      const expected = classifyRenewal({ status, error: effectiveError })
      const after = w.raw(id) as ConnectionRecord
      // Only a registered client refused by a client-fault code is dropped (the sealed clients change).
      const drops = p === 'std' && expected.kind === 'client_fault' && isClientFaultError(effectiveError)

      if (expected.kind === 'ended' || drops) {
        expect(after.state).toBe('sign_in_again')
        expect(after.token).toBeNull()
        expect(after.refresh).toBeNull()
        expect(!out.ok && out.error.code).toBe('credentials_rejected')
      } else {
        expect(after.state).toBe('live')
        expect(after.token).toEqual(before.token)
        expect(after.refresh).toEqual(before.refresh)
        expect(after.generation).toBe(before.generation)
        expect(!out.ok && out.error.code).toBe(expected.code)
      }
      if (drops) expect(after.client).not.toEqual(before.client)
      else expect(after.client).toEqual(before.client)
      expect(consoleNoise).toEqual([])
    },
  )
})

describe('named renewal cases (checklist 3, N53 plants 1 and 2)', () => {
  it('invalid_client keeps the tool connected with credentials intact, reports client_fault, and backs off across sequential calls (Opus M1)', async () => {
    const { w, fx, id } = await liveStdWorld('invclient')
    const before = w.raw(id) as ConnectionRecord
    const base = fx.fetch
    let tokenCalls = 0
    w.upstream = async req => {
      if (req.url.endsWith(TOKEN('cimd-only'))) {
        tokenCalls++
        return Response.json({ error: 'invalid_client' }, { status: 401 })
      }
      return base(req)
    }
    const r1 = await w.core(id).connectionCall(id, { kind: 'list' })
    const r2 = await w.core(id).connectionCall(id, { kind: 'list' })
    const r3 = await w.core(id).connectionCall(id, { kind: 'list' })
    expect(r1).toMatchObject({ ok: false, error: { code: 'client_fault' }, sent: 'no' })
    expect(r2).toMatchObject({ ok: false, error: { code: 'client_fault' }, sent: 'no' })
    expect(r3).toMatchObject({ ok: false, error: { code: 'client_fault' }, sent: 'no' })
    expect(tokenCalls).toBe(1)
    const after = w.raw(id) as ConnectionRecord
    expect(after.state).toBe('live')
    expect(after.token).toEqual(before.token)
    expect(after.refresh).toEqual(before.refresh)
    expect(after.lastError?.code).toBe('client_fault')
  })

  it('invalid_client on a client we registered ends the login and drops that registration, so the next sign-in registers again', async () => {
    const { w, fx, id } = await liveStdWorld('invreg', 'std')
    const registrations = fx.as.registrations.length
    const base = fx.fetch
    w.upstream = async req => (req.url.endsWith(TOKEN('std')) ? Response.json({ error: 'invalid_client' }, { status: 401 }) : base(req))
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    const after = w.raw(id) as ConnectionRecord
    expect(after).toMatchObject({ state: 'sign_in_again', token: null, refresh: null })
    w.upstream = base
    const again = await w.deps().hooks.startConnectionSignIn({ deps: w.deps() }, { actor: firstAdmin, accountId: id })
    expect(again.ok).toBe(true)
    expect(fx.as.registrations.length).toBe(registrations + 1)
  })

  it('a bare 401 (a proxy\'s page, no client-fault code) on a client we registered keeps the login and the registration', async () => {
    const { w, fx, id } = await liveStdWorld('bare401', 'std')
    const before = w.raw(id) as ConnectionRecord
    const base = fx.fetch
    w.upstream = async req => (req.url.endsWith(TOKEN('std')) ? new Response('<html>401 Unauthorized</html>', { status: 401, headers: { 'content-type': 'text/html' } }) : base(req))
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'client_fault' }, sent: 'no' })
    expect(w.raw(id)).toMatchObject({ state: 'live', token: before.token, refresh: before.refresh, client: before.client })
  })

  it('renewed() preserves M4-H list-refresh lastError (freshForCall stays false) and 503 renewal does not write lastError (Opus M2)', async () => {
    const { w, fx, id } = await liveStdWorld('lasterr')
    const r0 = w.raw(id) as ConnectionRecord
    // Past a failed refresh's grace (snapshot.ts `failedGraceMs`): within it the last whole list holds whatever the error.
    const listAt = w.clock.ms - (LIST_TTL.callFloorMs + LIST_TTL.failedGraceMs + 5_000)
    const errAt = w.clock.ms - 1_000
    const staleWithListError: ConnectionRecord = {
      ...r0,
      list: { fetchedAtMs: listAt, ttlMs: 0, complete: true },
      lastError: { code: 'result_too_large', atMs: errAt },
    }
    expect(freshForCall(staleWithListError, { fetchedAtMs: listAt, untilMs: Infinity }, w.clock.ms)).toBe(false)
    const afterRenewed = renewed(staleWithListError, r0.token!, r0.refresh!)
    expect(afterRenewed.lastError).toEqual({ code: 'result_too_large', atMs: errAt })
    expect(freshForCall(afterRenewed, { fetchedAtMs: listAt, untilMs: Infinity }, w.clock.ms)).toBe(false)
    // Clearing only client_fault when renewed() succeeds:
    const afterClientFault = renewed({ ...staleWithListError, lastError: { code: 'client_fault', atMs: errAt } }, r0.token!, r0.refresh!)
    expect(afterClientFault.lastError).toBeNull()

    // A 503 renewal does not overwrite ConnectionRecord.lastError (the tracker holds the backoff).
    const base = fx.fetch
    w.upstream = async req => (req.url.endsWith(TOKEN('cimd-only')) ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 }) : base(req))
    w.store(id).put('record', { ...r0, lastError: null })
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect((w.raw(id) as ConnectionRecord).lastError).toBeNull()

    // Live path: a client_fault renewal must not overwrite an existing M4-H list failure (e.g. result_too_large).
    const { w: w2, fx: fx2, id: id2 } = await liveStdWorld('lasterrcf')
    const r2 = w2.raw(id2) as ConnectionRecord
    const listErr = { code: 'result_too_large' as const, atMs: w2.clock.ms - 1_000 }
    w2.store(id2).put('record', { ...r2, lastError: listErr })
    const base2 = fx2.fetch
    w2.upstream = async req => (req.url.endsWith(TOKEN('cimd-only')) ? Response.json({ error: 'invalid_client' }, { status: 401 }) : base2(req))
    expect(await w2.core(id2).connectionCall(id2, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'client_fault' }, sent: 'no' })
    expect((w2.raw(id2) as ConnectionRecord).lastError).toEqual(listErr)
  })

  it('invalid_grant and provider ended-grant codes show Reconnect (sign_in_again) and drop tokens', async () => {
    for (const [code, status] of [
      ['invalid_grant', 400],
      ['bad_refresh_token', 200],
      ['TOKEN_EXPIRED', 401],
      ['USER_CREDENTIALS_CHANGED', 403],
      ['refresh_token_already_used', 400],
      ['login_required', 401],
    ] as const) {
      const { w, fx, id } = await liveStdWorld(`end${code.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10)}`)
      const base = fx.fetch
      w.upstream = async req => (req.url.endsWith(TOKEN('cimd-only')) ? Response.json({ error: code }, { status }) : base(req))
      const out = await w.core(id).connectionCall(id, { kind: 'list' })
      expect(out, code).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
      const after = w.raw(id) as ConnectionRecord
      expect(after.state, code).toBe('sign_in_again')
      expect(after.token, code).toBeNull()
      expect(after.refresh, code).toBeNull()
    }
  })

  it('an expired token with no refresh token ends the login: the tools read leaves it sign_in_again, never unavailable', async () => {
    const { w, fx, id } = await liveStdWorld('norefresh')
    const signed = w.raw(id) as ConnectionRecord
    w.store(id).put('record', { ...signed, refresh: null })
    const tokensBefore = fx.as.tokenRequests.length
    // The page's read refreshes the stale list first; the held list still answers, and the record says why it can't refresh.
    expect((await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).ok).toBe(true)
    expect(w.raw(id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null, generation: signed.generation })
    expect(fx.as.tokenRequests).toHaveLength(tokensBefore)
  })

  it('a renewal whose registered client is no longer saved ends the login: sign_in_again, no token request', async () => {
    const { w, fx, id } = await liveStdWorld('noclient', 'std')
    const signed = w.raw(id) as ConnectionRecord
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    // A later sign-in, abandoned, registered another client and replaced the saved one.
    const clients: StoredClients = { v: 1, registered: { issuer: issuerOf('std'), clientId: 'std-client-replaced', clientSecret: 's', authMethod: 'client_secret_basic', expiresAtMs: null }, app: null }
    w.store(id).put('record', { ...signed, client: await seal(ring.ring, id, 'client', JSON.stringify(clients)) })
    const tokensBefore = fx.as.tokenRequests.length
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    expect(w.raw(id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null, generation: signed.generation })
    expect(fx.as.tokenRequests).toHaveLength(tokensBefore)
  })

  it('a server 401 to a login with no refresh token ends it; with a refresh token held it is renewed once, and refused again, ends too', async () => {
    for (const held of [false, true]) {
      const { w, fx, id } = await liveStdWorld(held ? 'srv401held' : 'srv401none')
      // Back inside the token's life: the hub sends it, and the server refuses it.
      w.clock.ms -= 2 * 3600_000
      fx.setClock(w.clock.ms)
      const signed = w.raw(id) as ConnectionRecord
      if (!held) w.store(id).put('record', { ...signed, refresh: null })
      const base = fx.fetch
      w.upstream = async req => (req.headers.get('Authorization')?.startsWith('Bearer ') ? new Response('', { status: 401 }) : base(req))
      expect(await w.core(id).connectionCall(id, { kind: 'list' }), String(held)).toMatchObject({ ok: false, error: { code: 'credentials_rejected' } })
      const after = w.raw(id) as ConnectionRecord
      // Held: renewed once, the server refuses the new token too, and the login ends; never a second renewal or a loop.
      expect(after, String(held)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null, generation: signed.generation })
      expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').length, String(held)).toBe(held ? 1 : 0)
    }
  })

  it('a 503 outage backs off, keeps the old credential intact, never starts a new sign-in, and retries later', async () => {
    const { w, fx, id } = await liveStdWorld('out503')
    const before = w.raw(id) as ConnectionRecord
    const base = fx.fetch
    let fail = true
    let tokenCalls = 0
    w.upstream = async req => {
      if (req.url.endsWith(TOKEN('cimd-only'))) {
        tokenCalls++
        if (fail) return Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers: { 'Retry-After': '15' } })
      }
      return base(req)
    }

    const r1 = await w.core(id).connectionCall(id, { kind: 'list' })
    expect(r1).toMatchObject({ ok: false, error: { code: 'upstream_unavailable', retryAfterMs: 15_000 }, sent: 'no' })
    expect(tokenCalls).toBe(1)
    expect(w.raw(id)).toMatchObject({ state: 'live', token: before.token, refresh: before.refresh })
    // Never starts a new sign-in: no pending item written.
    expect([...w.store(id).map.keys()].filter(k => k.startsWith('pending:'))).toEqual([])

    // Inside backoff window: zero extra token requests.
    w.clock.ms += 10_000
    fx.setClock(w.clock.ms)
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(tokenCalls).toBe(1)

    // After Retry-After and outage recovery: retries and succeeds.
    fail = false
    w.clock.ms += 6_000
    fx.setClock(w.clock.ms)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    expect(tokenCalls).toBe(2)
  })

  it('a 429 rate limit backs off, keeps the old credential intact, and retries after Retry-After', async () => {
    const { w, fx, id } = await liveStdWorld('rl429')
    const before = w.raw(id) as ConnectionRecord
    const base = fx.fetch
    let fail = true
    let tokenCalls = 0
    w.upstream = async req => {
      if (req.url.endsWith(TOKEN('cimd-only'))) {
        tokenCalls++
        if (fail) return Response.json({ error: 'slow_down' }, { status: 429, headers: { 'Retry-After': '20' } })
      }
      return base(req)
    }

    const r1 = await w.core(id).connectionCall(id, { kind: 'list' })
    expect(r1).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 20_000 }, sent: 'no' })
    expect(w.raw(id)).toMatchObject({ state: 'live', token: before.token, refresh: before.refresh })
    expect(tokenCalls).toBe(1)

    w.clock.ms += 19_000
    fx.setClock(w.clock.ms)
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'rate_limited' }, sent: 'no' })
    expect(tokenCalls).toBe(1)

    fail = false
    w.clock.ms += 2_000
    fx.setClock(w.clock.ms)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    expect(tokenCalls).toBe(2)
  })

  it('only a run of unreadable answers ends the login: a 503, a 429 or a timeout never counts and starts the run again', async () => {
    const { w, fx, id } = await liveStdWorld('unread')
    const signed = w.raw(id) as ConnectionRecord
    w.store(id).put('record', { ...signed, lastError: { code: 'result_too_large', atMs: w.clock.ms } })
    const base = fx.fetch
    let answer = 'garbage'
    let tokenCalls = 0
    w.upstream = async req => {
      if (!req.url.endsWith(TOKEN('cimd-only'))) return base(req)
      tokenCalls++
      if (answer === 'timeout') throw new DOMException('deadline', 'TimeoutError')
      if (answer === 'garbage') return new Response('<html>not a token</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      return Response.json({ error: answer === '429' ? 'slow_down' : 'temporarily_unavailable' }, { status: Number(answer) })
    }
    const renew = async (as: string, times: number) => {
      answer = as
      for (let i = 0; i < times; i++) {
        await w.core(id).connectionCall(id, { kind: 'list' })
        w.clock.ms += renewalBackoffMs(4) + 1
        fx.setClock(w.clock.ms)
      }
    }

    for (const other of ['503', '429', 'timeout']) {
      await renew('garbage', UNREADABLE_RENEWAL_CAP - 1)
      await renew(other, 1)
    }
    await renew('503', UNREADABLE_RENEWAL_CAP)
    await renew('429', UNREADABLE_RENEWAL_CAP)
    await renew('timeout', UNREADABLE_RENEWAL_CAP)
    await renew('garbage', UNREADABLE_RENEWAL_CAP - 1)
    expect(w.raw(id)).toMatchObject({ state: 'live', token: signed.token, refresh: signed.refresh })

    const before = tokenCalls
    await renew('garbage', 2)
    expect(w.raw(id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null, generation: signed.generation, lastError: null })
    expect(tokenCalls).toBe(before + 1)
  })

  it('backoff schedule grows across consecutive transient failures and respects Retry-After', () => {
    expect(renewalBackoffMs(1)).toBe(1_000)
    expect(renewalBackoffMs(2)).toBe(5_000)
    expect(renewalBackoffMs(3)).toBe(30_000)
    expect(renewalBackoffMs(4)).toBe(300_000)
    expect(renewalBackoffMs(10)).toBe(300_000)
    expect(renewalBackoffMs(1, 25_000)).toBe(25_000)
    expect(renewalBackoffMs(4, 5_000)).toBe(300_000)
  })
})

describe('a server 401 to a token inside its life, with a refresh token held', () => {
  /**
   * A live login back inside its token's life, its first tool confirmed a read on a whole list; then a server that
   * refuses the first token it sees (revoked at its end) and takes any other.
   */
  async function revokedWorld(slug: string) {
    const { w, fx, id } = await liveStdWorld(slug)
    w.clock.ms -= 2 * 3600_000
    fx.setClock(w.clock.ms)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    const listed = w.raw(id) as ConnectionRecord
    const tool = listed.tools[0]!
    w.store(id).put('record', { ...listed, state: 'live', tools: listed.tools.map(x => (x.name === tool.name ? { ...x, mode: 'read' as const, confirmedHash: x.defHash, confirmedGen: listed.generation } : x)) })
    const base = fx.fetch
    let revoked: string | null = null
    const seen: string[] = []
    w.upstream = async req => {
      const auth = req.headers.get('Authorization')
      if (!auth?.startsWith('Bearer ')) return base(req)
      seen.push(auth === (revoked ??= auth) ? 'old' : 'new')
      return auth === revoked ? new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }) : base(req)
    }
    const refreshes = () => fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').length
    return { w, fx, id, tool: tool.name, seen, refreshes }
  }

  it('renews once and sends the list again with the new token: stored whole, still live, the same generation', async () => {
    const { w, id, seen, refreshes } = await revokedWorld('rev401')
    const signed = w.raw(id) as ConnectionRecord
    const out = await w.core(id).connectionCall(id, { kind: 'list' })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(refreshes()).toBe(1)
    expect(seen[0]).toBe('old')
    expect(seen.slice(seen.indexOf('new'))).not.toContain('old')
    const after = w.raw(id) as ConnectionRecord
    expect(after).toMatchObject({ state: 'live', generation: signed.generation, policyRev: signed.policyRev, lastError: null, list: { complete: true } })
    expect(after.token).not.toEqual(signed.token)
  })

  // They answer a temporary error, not sign in again: the login works again.
  it('a read refused at its own tools/call (it may have left) is not sent again, but the token is renewed once for reads refused together; the next read runs', async () => {
    const { w, id, tool, seen, refreshes } = await revokedWorld('rev401read')
    const read = () => w.core(id).connectionCall(id, { kind: 'read', tool, args: { query: 'fern' } })
    const refused = { ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' }
    expect(await Promise.all([read(), read()])).toMatchObject([refused, refused])
    expect([seen, refreshes()]).toEqual([['old', 'old'], 1])
    expect((await read()).ok).toBe(true)
    expect([seen.slice(2).every(s => s === 'new'), refreshes()]).toEqual([true, 1])
    expect(w.raw(id)).toMatchObject({ state: 'live' })
  })

  // The login server renews every time, but the tool server has ended the session: no renewal helps, so the read's
  // list (stale, so listed first) ends the login, where a failed list would leave it `unavailable` with nothing to fix it.
  it('a server that refuses even the token renewed for it ends the login: sign_in_again, never unavailable, and nothing renews again', async () => {
    const { w, id, tool, refreshes } = await revokedWorld('rev401all')
    const base = w.upstream
    w.upstream = async req => (req.headers.get('Authorization')?.startsWith('Bearer ') ? new Response('', { status: 401 }) : base(req))
    const signed = w.raw(id) as ConnectionRecord
    w.store(id).put('record', { ...signed, list: { ...signed.list!, complete: false } })
    const hubName = signed.tools.find(t => t.name === tool)!.hubName
    const read = () => connectionReads(w.deps(), undefined).call(hubName, { query: 'fern' })
    expect(await read()).toMatchObject({ ok: false, error: { code: 'credentials_rejected' } })
    expect(refreshes()).toBe(1)
    expect(w.raw(id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null, generation: signed.generation })
    // Ended for good: a list is refused at once, the tool is no longer listed to read, and nothing is renewed again.
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    expect(await read()).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect([refreshes(), (w.raw(id) as ConnectionRecord).state]).toEqual([1, 'sign_in_again'])
  })

  it('a server that refuses every token at the tools/call: the first read renews and answers a retry; the retry, refused again, says sign in again and renews nothing until the wait is over', async () => {
    const { w, fx, id, tool, refreshes } = await revokedWorld('rev401call')
    const base = w.upstream
    w.upstream = async req => (req.headers.get('Authorization')?.startsWith('Bearer ') ? new Response('', { status: 401 }) : base(req))
    const read = () => w.core(id).connectionCall(id, { kind: 'read', tool, args: { query: 'fern' } })
    expect(await read()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refreshes()).toBe(1)
    expect(await read()).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'unknown' })
    expect(refreshes()).toBe(1)
    w.clock.ms += renewalBackoffMs(1) + 1
    fx.setClock(w.clock.ms)
    expect(await read()).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'unknown' })
    expect(refreshes()).toBe(2)
    // The wait grew with the second refusal: past the first wait again, still nothing renews.
    w.clock.ms += renewalBackoffMs(1) + 1
    fx.setClock(w.clock.ms)
    expect(await read()).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'unknown' })
    expect(refreshes()).toBe(2)
    // The server takes the token again: the count clears, so a later refusal is a first one, answered with a retry.
    w.upstream = fx.fetch
    w.clock.ms += renewalBackoffMs(2) + 1
    fx.setClock(w.clock.ms)
    expect((await read()).ok).toBe(true)
    w.upstream = async req => (req.headers.get('Authorization')?.startsWith('Bearer ') ? new Response('', { status: 401 }) : base(req))
    expect(await read()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refreshes()).toBe(3)
  })

  it('a read whose 401 comes back after another read renewed the token is no new refusal: both answer a retry, one renewal', async () => {
    const { w, id, tool, refreshes } = await revokedWorld('rev401late')
    const base = w.upstream
    let bearers = 0
    let releaseSecond!: () => void
    const held = new Promise<void>(r => (releaseSecond = r))
    w.upstream = async req => {
      if (req.headers.get('Authorization')?.startsWith('Bearer ') && ++bearers === 2) await held
      return base(req)
    }
    const read = () => w.core(id).connectionCall(id, { kind: 'read', tool, args: { query: 'fern' } })
    let firstDone!: () => void
    const first = new Promise<void>(r => (firstDone = r))
    const both = [read(), read()].map(p => p.finally(() => firstDone()))
    await first
    releaseSecond()
    const retry = { ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' }
    expect(await Promise.all(both)).toMatchObject([retry, retry])
    expect(refreshes()).toBe(1)
    expect((await read()).ok).toBe(true)
  })

  it('a renewal that lands while a call takes its credential is used after that call\'s 401: no second refresh', async () => {
    const { w, id, refreshes } = await revokedWorld('rev401gap')
    let first = true
    w.hooks.credentialFor = async ctx => {
      const out = await signInCredential(ctx)
      if (first) {
        first = false
        await signInCredential({ ...ctx, rejected: ctx.read()!.token! })
      }
      return out
    }
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    expect(refreshes()).toBe(1)
  })

  it('a renewal the server ends (invalid_grant) after the 401: the login ends (sign_in_again) and nothing is sent again', async () => {
    const { w, id, seen } = await revokedWorld('rev401ended')
    const base = w.upstream
    let tokenCalls = 0
    w.upstream = async req => {
      if (!req.url.endsWith(TOKEN('cimd-only'))) return base(req)
      tokenCalls++
      return Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    const sent = seen.length
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    expect([seen.length, seen.includes('new'), tokenCalls]).toEqual([sent, false, 1])
    expect(w.raw(id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null })
  })

  it('a renewal that fails for now (503) after the 401: the login stays live with its tokens, and backs off', async () => {
    const { w, id, seen } = await revokedWorld('rev401down')
    const signed = w.raw(id) as ConnectionRecord
    const base = w.upstream
    let tokenCalls = 0
    w.upstream = async req => {
      if (!req.url.endsWith(TOKEN('cimd-only'))) return base(req)
      tokenCalls++
      return Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
    }
    // The login is kept, so the answer is the token server's own, never "sign in again".
    const down = { ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' }
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject(down)
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject(down)
    expect([seen.includes('new'), tokenCalls]).toEqual([false, 1])
    expect(w.raw(id)).toMatchObject({ state: 'live', token: signed.token, refresh: signed.refresh })
  })

  it('a renewal that failed for now, then a refusal at the tools/call once it is back: a first refusal, answered with a retry', async () => {
    const { w, fx, id, tool, refreshes } = await revokedWorld('rev401after503')
    const base = w.upstream
    let down = true
    w.upstream = async req => (down && req.url.endsWith(TOKEN('cimd-only')) ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 }) : base(req))
    const read = () => w.core(id).connectionCall(id, { kind: 'read', tool, args: { query: 'fern' } })
    expect(await read()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    // The token server is back once the wait is over; the read's 401 renews, and that is the server's first refusal.
    down = false
    w.clock.ms += renewalBackoffMs(1) + 1
    fx.setClock(w.clock.ms)
    expect(await read()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refreshes()).toBe(1)
  })
})
