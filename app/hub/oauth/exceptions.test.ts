// Table-driven fixture tests for the OAuth exceptions (connect plan sections 6.3, 6.4 and 7):
// - Nine planted exception rows (E1 to E7, E10, E12) over the FixtureLoginServer (`app/test/upstreams/mcp/as.ts`),
//   each annotated with whether the SDK helper or our code handles it.
// - Flaws F1 to F4 closed on the `flow.ts` path (the static path's `protocol.ts` branches went with open-tools T3b).
// - Raw-answer isolation (a planted failure): non-JSON bodies and error_description text never reach the SDK or console.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endpointBaseOf, FIXTURE_APP, issuerOf, type ProfileId } from '../../test/upstreams/mcp/as'
import type { McpFixtures } from '../../test/upstreams/mcp/index'
import { seal } from '../crypto/envelope'
import { parseKeyRing } from '../crypto/keyring'
import type { ConnectionDestinations, HubResult } from '../index/contract'
import { prepareConnection } from '../connections/gateway'
import { connectionHooks, objectOps } from '../connections/hooks'
import type { ConnectionRecord } from '../connections/record'
import { ConnWorld, firstAdmin, server } from '../connections/testing/kit'
import { fixtures, MODERN } from '../testing/fixtures/kit'
import { OAUTH_EXCEPTIONS } from './exceptions'
import type { StoredClients } from './flow'
import { normaliseTokenBody, sanitiseTokenResponse, type TokenErrorTracker } from './normalise'

const ENDPOINT = (p: ProfileId) => `${MODERN}/as/${p}/mcp`

function destinationsFor(p: ProfileId): ConnectionDestinations {
  const ep = endpointBaseOf(p)
  const issuer = issuerOf(p)
  const iu = new URL(issuer)
  return {
    mcp: ENDPOINT(p),
    metadata: [
      `${MODERN}/.well-known/oauth-protected-resource/as/${p}/mcp`,
      `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`,
      `${iu.origin}/.well-known/openid-configuration${iu.pathname}`,
    ],
    issuer,
    authorize: `${ep}/authorize`,
    token: `${ep}/token`,
    registration: p === 'noreg' ? null : `${ep}/register`,
    revoke: `${ep}/revoke`,
  }
}

type World = { w: ConnWorld; fx: McpFixtures }

function makeWorld(fx: McpFixtures = fixtures()): World {
  const w = new ConnWorld(fx.fetch)
  w.ops = objectOps
  w.hooks = { ...connectionHooks }
  w.clock.ms = Date.UTC(2026, 10, 29, 9, 0, 0)
  fx.setClock(w.clock.ms)
  return { w, fx }
}

const raw = (w: ConnWorld, id: string) => w.raw(id) as ConnectionRecord

const codeOf = (r: HubResult<unknown>): string => (r.ok ? 'ok' : r.error.code)

async function prep(w: ConnWorld, slug: string, p: ProfileId): Promise<string> {
  const r = await prepareConnection(w.deps(), server, {
    actor: firstAdmin,
    slug,
    binding: { transport: 'https', path: 'signin', destinations: destinationsFor(p), settings: {} },
  })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return `mcp:${slug}`
}

async function start(w: ConnWorld, id: string): Promise<string> {
  const r = await w.deps().hooks.startConnectionSignIn({ deps: w.deps() }, { actor: firstAdmin, accountId: id })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl
}

async function authorize(fx: McpFixtures, url: string): Promise<URL> {
  const res = await fx.fetch(new Request(url))
  expect(res.status, await res.clone().text()).toBe(302)
  return new URL(res.headers.get('Location')!)
}

async function complete(w: ConnWorld, id: string, cb: URL): Promise<HubResult<{ accountId: string }>> {
  const iss = cb.searchParams.getAll('iss')
  return w.core(id).completeConnect({
    state: cb.searchParams.get('state')!,
    code: cb.searchParams.get('code')!,
    memberId: firstAdmin.memberId,
    iss: iss.length > 0 ? iss : null,
  })
}

async function signInAndLive(w: ConnWorld, fx: McpFixtures, slug: string, p: ProfileId): Promise<string> {
  const id = await prep(w, slug, p)
  const url = await start(w, id)
  const cb = await authorize(fx, url)
  const done = await complete(w, id, cb)
  expect(done, JSON.stringify(done)).toEqual({ ok: true, value: { accountId: id } })
  const r = raw(w, id)
  w.store(id).put('record', { ...r, state: 'live' })
  return id
}

function advancePastExpiry(w: ConnWorld, fx: McpFixtures): void {
  w.clock.ms += 2 * 3600_000
  fx.setClock(w.clock.ms)
}

let consoleWarnings: string[] = []
beforeEach(() => {
  consoleWarnings = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void consoleWarnings.push(a.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void consoleWarnings.push(a.map(String).join(' ')))
  vi.spyOn(console, 'debug').mockImplementation((...a: unknown[]) => void consoleWarnings.push(a.map(String).join(' ')))
})
afterEach(() => vi.restoreAllMocks())

describe('exceptions table metadata (E1 to E12)', () => {
  it('lists all twelve rows with handler attribution and plain notes', () => {
    expect(OAUTH_EXCEPTIONS.map(r => r.id)).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9', 'E10', 'E11', 'E12'])
    for (const row of OAUTH_EXCEPTIONS) {
      expect(row.note.length).toBeGreaterThan(10)
      expect(row.providers.length).toBeGreaterThan(0)
    }
    // The three security exceptions; E8 and E9 are the two named profiles, E11 has none.
    expect(OAUTH_EXCEPTIONS.filter(r => r.security === true).map(r => r.id)).toEqual(['E8', 'E9', 'E11'])
    expect(OAUTH_EXCEPTIONS.filter(r => r.handler === 'profile').map(r => [r.id, r.profile])).toEqual([
      ['E8', 'microsoft-entra-template-issuer'],
      ['E9', 'microsoft-v2-no-resource'],
    ])
  })
})

describe('table-driven fixture tests: nine rows (E1 to E7, E10, E12)', () => {
  type RowCase = {
    row: string
    profile: ProfileId
    handledBy: string
    run: (env: World) => Promise<void>
  }

  const rows: RowCase[] = [
    {
      row: 'E1 (F1): missing token_type -> treated as Bearer',
      profile: 'e1',
      handledBy: 'our normaliser (normalise.ts fills "Bearer"; SDK OAuthTokensSchema requires token_type)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e1', 'e1')
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').map(t => t.outcome)).toEqual(['ok'])
      },
    },
    {
      row: 'E2 (F1): non-Bearer token_type ("bot") accepted',
      profile: 'e2',
      handledBy: 'SDK helper + our normaliser (accepts any non-DPoP string)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e2', 'e2')
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
      },
    },
    {
      row: 'E2: DPoP token_type refused and revoked',
      profile: 'e2-dpop',
      handledBy: 'our code (flow.ts isDpopTokenType refuses and revokes staged token)',
      run: async ({ w, fx }) => {
        const id = await prep(w, 'e2dpop', 'e2-dpop')
        const cb = await authorize(fx, await start(w, id))
        const done = await complete(w, id, cb)
        expect(done).toMatchObject({ ok: false, error: { code: 'connect_refused' } })
        expect(raw(w, id).token).toBeNull()
        expect(fx.as.revoked).toHaveLength(2)
      },
    },
    {
      row: 'E3 (F4): scope is null -> keeps asked scopes on sign-in and held scopes on renewal',
      profile: 'e3-null',
      handledBy: 'our normaliser (normalise.ts strips null; SDK rejects scope: null) + our code (flow.ts)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e3null', 'e3-null')
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').map(t => t.outcome)).toEqual(['ok'])
      },
    },
    {
      row: 'E3 (F4): scope absent -> keeps asked scopes on sign-in and held scopes on renewal',
      profile: 'e3-absent',
      handledBy: 'our code (flow.ts defaults undefined scope to asked/held scopes)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e3absent', 'e3-absent')
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').map(t => t.outcome)).toEqual(['ok'])
      },
    },
    {
      row: 'E4 (F4): comma-separated scopes -> split on comma',
      profile: 'e4',
      handledBy: 'our normaliser (normalise.ts normalises comma-separated scopes to space-separated)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e4', 'e4')
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
      },
    },
    {
      row: 'E5 (F3): errors sent with HTTP 200 -> read error regardless of status',
      profile: 'e5',
      handledBy: 'our normaliser (normalise.ts reads error on 2xx) + our code (exceptions.ts)',
      run: async ({ w, fx }) => {
        // Code exchange error with HTTP 200 (invalid code).
        const idBad = await prep(w, 'e5bad', 'e5')
        const cbBad = await authorize(fx, await start(w, idBad))
        cbBad.searchParams.set('code', 'wrong-code')
        expect(codeOf(await complete(w, idBad, cbBad))).toBe('connect_refused')
        // Renewal error with HTTP 200 (`invalid_grant`) ends the login.
        const id = await signInAndLive(w, fx, 'e5', 'e5')
        advancePastExpiry(w, fx)
        const out = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(out).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
        expect(raw(w, id).state).toBe('sign_in_again')
        expect(raw(w, id).token).toBeNull()
        expect(raw(w, id).refresh).toBeNull()
      },
    },
    {
      row: 'E6 (F2): 401 incorrect_client_credentials on code exchange -> client_fault',
      profile: 'e6-code',
      handledBy: 'our code (exceptions.ts classifies provider client rejection as client_fault)',
      run: async ({ w, fx }) => {
        const id = await prep(w, 'e6code', 'e6-code')
        const cb = await authorize(fx, await start(w, id))
        expect(codeOf(await complete(w, id, cb))).toBe('client_fault')
        expect(raw(w, id).token).toBeNull()
      },
    },
    {
      row: 'E6 (F2): 401 incorrect_client_credentials on renewal of a registered client -> Sign in again, registration dropped',
      profile: 'e6-refresh',
      handledBy: 'our code (exceptions.ts classifies it; flow.ts ends the login and drops the registration; an ID page or app client keeps it, renewal.property.test.ts)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e6ref', 'e6-refresh')
        advancePastExpiry(w, fx)
        const out = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(out).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
        expect(raw(w, id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null })
        // The registration went with it: the next start registers again.
        const registrations = fx.as.registrations.length
        await start(w, id)
        expect(fx.as.registrations.length).toBe(registrations + 1)
      },
    },
    {
      row: 'E7 (F2): renewal invalid_grant -> sign_in_again (Reconnect)',
      profile: 'e7-grant',
      handledBy: 'our code (exceptions.ts + flow.ts)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e7grant', 'e7-grant')
        advancePastExpiry(w, fx)
        const out = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(out).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
        expect(raw(w, id).state).toBe('sign_in_again')
        expect(raw(w, id).token).toBeNull()
        expect(raw(w, id).refresh).toBeNull()
      },
    },
    {
      row: 'E7 (F2): renewal invalid_client on a registered client -> Sign in again, registration dropped',
      profile: 'e7-client',
      handledBy: 'our code (exceptions.ts + flow.ts)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e7client', 'e7-client')
        advancePastExpiry(w, fx)
        const out = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(out).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
        expect(raw(w, id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null })
        // The registration went with it: the next start registers again.
        const registrations = fx.as.registrations.length
        await start(w, id)
        expect(fx.as.registrations.length).toBe(registrations + 1)
      },
    },
    {
      row: 'E7 (F2): renewal 503 with Retry-After -> backs off, keeps old credential, retries later',
      profile: 'e7-unavailable',
      handledBy: 'our code (exceptions.ts + flow.ts backoff)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e7unavail', 'e7-unavailable')
        const before = raw(w, id)
        advancePastExpiry(w, fx)
        const first = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(first).toMatchObject({ ok: false, error: { code: 'upstream_unavailable', retryAfterMs: 30_000 }, sent: 'no' })
        expect(raw(w, id).state).toBe('live')
        expect(raw(w, id).token).toEqual(before.token)
        expect(raw(w, id).refresh).toEqual(before.refresh)
        const sendsAfterFirst = fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').length
        // During backoff: no request leaves.
        w.clock.ms += 10_000
        fx.setClock(w.clock.ms)
        const during = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(during).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
        expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token')).toHaveLength(sendsAfterFirst)
        // Outage clears and Retry-After elapses: retries with intact refresh token and succeeds.
        fx.as.renewalOverride.set('e7-unavailable', 'ok')
        w.clock.ms += 25_000
        fx.setClock(w.clock.ms)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        expect(raw(w, id).state).not.toBe('sign_in_again')
        expect(raw(w, id).lastError).toBeNull()
      },
    },
    {
      row: 'E7 (F2): renewal 429 slow_down with Retry-After -> backs off, keeps old credential, retries later',
      profile: 'e7-rate-limited',
      handledBy: 'our code (exceptions.ts + flow.ts backoff)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e7rl', 'e7-rate-limited')
        const before = raw(w, id)
        advancePastExpiry(w, fx)
        const first = await w.core(id).connectionCall(id, { kind: 'list' })
        expect(first).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 30_000 }, sent: 'no' })
        expect(raw(w, id).state).toBe('live')
        expect(raw(w, id).token).toEqual(before.token)
        expect(raw(w, id).refresh).toEqual(before.refresh)
        const sendsAfterFirst = fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').length
        w.clock.ms += 15_000
        fx.setClock(w.clock.ms)
        expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'rate_limited' }, sent: 'no' })
        expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token')).toHaveLength(sendsAfterFirst)
        fx.as.renewalOverride.set('e7-rate-limited', 'ok')
        w.clock.ms += 20_000
        fx.setClock(w.clock.ms)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
      },
    },
    {
      row: 'E10: RFC 8414 redirects (302) -> never follows redirect, falls back to OIDC insertion',
      profile: 'e10-redirect',
      handledBy: 'our fetch (strips Location on 3xx) + SDK helper (discoverAuthorizationServerMetadata falls through)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e10redir', 'e10-redirect')
        // Must NEVER have fetched `std`'s metadata (the redirect target).
        expect(fx.log.entries.some(e => e.path.includes('/std'))).toBe(false)
        expect(fx.log.entries.some(e => e.path === '/.well-known/openid-configuration/e10-redirect')).toBe(true)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
      },
    },
    {
      row: 'E10: RFC 8414 answers 401 -> falls back to OIDC insertion',
      profile: 'e10-401',
      handledBy: 'our normaliser (strips body on 401) + SDK helper (discoverAuthorizationServerMetadata falls through)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e10401', 'e10-401')
        expect(fx.log.entries.some(e => e.path === '/.well-known/openid-configuration/e10-401')).toBe(true)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
      },
    },
    {
      row: 'E12: client_secret_post only -> uses body form for registered client and pre-registered app',
      profile: 'e12',
      handledBy: 'SDK helper (selectClientAuthMethod) + flow.ts (registrationMethod)',
      run: async ({ w, fx }) => {
        // Dynamic registration picks client_secret_post.
        const id = await signInAndLive(w, fx, 'e12reg', 'e12')
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        expect(fx.as.tokenRequests.filter(t => t.profile === 'e12').every(t => t.authMethod === 'client_secret_post')).toBe(true)

        // Pre-registered app (method: null) also uses client_secret_post when registration refuses and falls through.
        const idApp = await prep(w, 'e12app', 'e12')
        const ring = await parseKeyRing(w.ringJson)
        if (!ring.ok) throw new Error('ring')
        const stored: StoredClients = { v: 1, registered: null, app: { clientId: FIXTURE_APP.clientId, clientSecret: FIXTURE_APP.clientSecret } }
        const sealedClient = await seal(ring.ring, idApp, 'client', JSON.stringify(stored))
        const r0 = raw(w, idApp)
        w.store(idApp).put('record', { ...r0, client: sealedClient })
        const baseFetch = fx.fetch
        w.upstream = async req => (req.url.endsWith('/e12/register') ? Response.json({ error: 'invalid_client_metadata' }, { status: 400 }) : baseFetch(req))
        const prev = fx.as.tokenRequests.length
        const url = await start(w, idApp)
        const cb = await authorize(fx, url)
        expect(await complete(w, idApp, cb)).toEqual({ ok: true, value: { accountId: idApp } })
        expect(fx.as.tokenRequests.slice(prev).every(t => t.authMethod === 'client_secret_post')).toBe(true)
      },
    },
  ]

  for (const tc of rows) {
    it(`${tc.row} [${tc.handledBy}]`, async () => {
      const env = makeWorld()
      await tc.run(env)
      expect(consoleWarnings, 'no console.warn/error/debug from SDK or hub').toEqual([])
    })
  }
})

describe('normalise.ts: raw answer isolation (N53 plant 3)', () => {
  it('never forwards non-JSON bodies, error_description or unknown fields to the SDK', async () => {
    const rawSecret = 'RAW_UPSTREAM_SENSITIVE_TEXT_9911'
    const tracker: TokenErrorTracker = { last: null }

    const htmlRes = sanitiseTokenResponse(500, `<html>${rawSecret}</html>`, new Headers(), tracker)
    expect(await htmlRes.text()).not.toContain(rawSecret)
    expect(tracker.last).toEqual({ status: 500, error: null })

    const errRes = sanitiseTokenResponse(
      200,
      JSON.stringify({ error: 'invalid_grant', error_description: rawSecret, extra: rawSecret }),
      new Headers(),
      tracker,
    )
    expect(errRes.status).toBe(400)
    const errText = await errRes.text()
    expect(errText).toBe('{"error":"invalid_grant"}')
    expect(errText).not.toContain(rawSecret)
    expect(tracker.last).toEqual({ status: 200, error: 'invalid_grant' })

    const okRes = sanitiseTokenResponse(
      200,
      JSON.stringify({ access_token: 'tok-1', scope: 'a,b', extra_field: rawSecret }),
      new Headers(),
      tracker,
    )
    const okJson = (await okRes.json()) as Record<string, unknown>
    expect(okJson).toEqual({ access_token: 'tok-1', token_type: 'Bearer', scope: 'a b' })
    expect(JSON.stringify(okJson)).not.toContain(rawSecret)
  })

  it('normaliseTokenBody handles F1, E2, E3, E4, E5 cleanly', () => {
    expect(normaliseTokenBody(200, JSON.stringify({ access_token: 't1' }))).toEqual({
      ok: true,
      body: { access_token: 't1', token_type: 'Bearer' },
    })
    expect(normaliseTokenBody(200, JSON.stringify({ access_token: 't1', token_type: 'bot', scope: null }))).toEqual({
      ok: true,
      body: { access_token: 't1', token_type: 'bot' },
    })
    expect(normaliseTokenBody(200, JSON.stringify({ access_token: 't1', token_type: 'Bearer', scope: 'read,write, read' }))).toEqual({
      ok: true,
      body: { access_token: 't1', token_type: 'Bearer', scope: 'read write' },
    })
    expect(normaliseTokenBody(200, JSON.stringify({ error: 'bad_refresh_token' }))).toEqual({
      ok: false,
      status: 200,
      error: 'bad_refresh_token',
    })
  })
})
