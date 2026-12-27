// Table-driven fixture tests for the OAuth exceptions (connect plan sections 6.3, 6.4 and 7):
// - Nine planted exception rows (E1 to E7, E10, E12) over the FixtureLoginServer (`app/test/upstreams/mcp/as.ts`),
//   each annotated with whether the SDK helper or our code handles it.
// - Flaws F1 to F4 closed on the `flow.ts` path (the static path's `protocol.ts` branches went with open-tools T3b).
// - Raw-answer isolation (a planted failure): non-JSON bodies and error_description text never reach the SDK or console.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { issuerOf, type ProfileId } from '../../test/upstreams/mcp/as'
import type { McpFixtures } from '../../test/upstreams/mcp/index'
import type { ConnectionDestinations } from '../index/contract'
import type { ConnWorld } from '../connections/testing/kit'
import { normaliseTokenBody, sanitiseTokenResponse, type TokenErrorTracker } from './normalise'
import { authorize, codeOf, complete, prep, raw, signIn, signinDestinations, start, started, storeApp, world, type World } from './testing/flow-kit'

/** The kit's binding, with the login server's OpenID address after its RFC 8414 one (E10 falls back to it). */
function destinationsFor(p: ProfileId): ConnectionDestinations {
  const d = signinDestinations(p)
  const iu = new URL(issuerOf(p))
  return { ...d, metadata: [...d.metadata, `${iu.origin}/.well-known/openid-configuration${iu.pathname}`] }
}

const prepFor = (w: ConnWorld, slug: string, p: ProfileId): Promise<string> => prep(w, slug, destinationsFor(p))
const authorizeUrl = async (w: ConnWorld, id: string): Promise<string> => started(await start(w, id)).authorizeUrl

async function signInAndLive(w: ConnWorld, fx: McpFixtures, slug: string, p: ProfileId): Promise<string> {
  const id = await prepFor(w, slug, p)
  await signIn(w, fx, id)
  w.store(id).put('record', { ...raw(w, id), state: 'live' })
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

/** A sign-in that works, and still does once its token is past its expiry and renewed. */
const worksAcrossRenewal = (slug: string, p: ProfileId) => async ({ w, fx }: World): Promise<void> => {
  const id = await signInAndLive(w, fx, slug, p)
  expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
  advancePastExpiry(w, fx)
  expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
  expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').map(t => t.outcome)).toEqual(['ok'])
}

/** A renewal whose registered client is refused: the login ends and the registration goes with it. */
const registrationDropped = (slug: string, p: ProfileId) => async ({ w, fx }: World): Promise<void> => {
  const id = await signInAndLive(w, fx, slug, p)
  advancePastExpiry(w, fx)
  const out = await w.core(id).connectionCall(id, { kind: 'list' })
  expect(out).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
  expect(raw(w, id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null })
  // The next start registers again.
  const registrations = fx.as.registrations.length
  await authorizeUrl(w, id)
  expect(fx.as.registrations.length).toBe(registrations + 1)
}

describe('table-driven fixture tests: nine rows (E1 to E7, E10, E12)', () => {
  type RowCase = {
    row: string
    handledBy: string
    run: (env: World) => Promise<void>
  }

  const rows: RowCase[] = [
    {
      row: 'E1 (F1): missing token_type -> treated as Bearer',
      handledBy: 'our normaliser (normalise.ts fills "Bearer"; SDK OAuthTokensSchema requires token_type)',
      run: worksAcrossRenewal('e1', 'e1'),
    },
    {
      row: 'E2 (F1): non-Bearer token_type ("bot") accepted',
      handledBy: 'SDK helper + our normaliser (accepts any non-DPoP string)',
      run: worksAcrossRenewal('e2', 'e2'),
    },
    {
      row: 'E2: DPoP token_type refused and revoked',
      handledBy: 'our code (flow.ts isDpopTokenType refuses and revokes staged token)',
      run: async ({ w, fx }) => {
        const id = await prepFor(w, 'e2dpop', 'e2-dpop')
        const cb = await authorize(fx, await authorizeUrl(w, id))
        const done = await complete(w, id, cb)
        expect(done).toMatchObject({ ok: false, error: { code: 'connect_refused' } })
        expect(raw(w, id).token).toBeNull()
        expect(fx.as.revoked).toHaveLength(2)
      },
    },
    {
      row: 'E3 (F4): scope is null -> keeps asked scopes on sign-in and held scopes on renewal',
      handledBy: 'our normaliser (normalise.ts strips null; SDK rejects scope: null) + our code (flow.ts)',
      run: worksAcrossRenewal('e3null', 'e3-null'),
    },
    {
      row: 'E3 (F4): scope absent -> keeps asked scopes on sign-in and held scopes on renewal',
      handledBy: 'our code (flow.ts defaults undefined scope to asked/held scopes)',
      run: worksAcrossRenewal('e3absent', 'e3-absent'),
    },
    {
      row: 'E4 (F4): comma-separated scopes -> split on comma',
      handledBy: 'our normaliser (normalise.ts normalises comma-separated scopes to space-separated)',
      run: worksAcrossRenewal('e4', 'e4'),
    },
    {
      row: 'E5 (F3): errors sent with HTTP 200 -> read error regardless of status',
      handledBy: 'our normaliser (normalise.ts reads error on 2xx) + our code (exceptions.ts)',
      run: async ({ w, fx }) => {
        // Code exchange error with HTTP 200 (invalid code).
        const idBad = await prepFor(w, 'e5bad', 'e5')
        const cbBad = await authorize(fx, await authorizeUrl(w, idBad))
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
      handledBy: 'our code (exceptions.ts classifies provider client rejection as client_fault)',
      run: async ({ w, fx }) => {
        const id = await prepFor(w, 'e6code', 'e6-code')
        const cb = await authorize(fx, await authorizeUrl(w, id))
        expect(codeOf(await complete(w, id, cb))).toBe('client_fault')
        expect(raw(w, id).token).toBeNull()
      },
    },
    {
      row: 'E6 (F2): 401 incorrect_client_credentials on renewal of a registered client -> Sign in again, registration dropped',
      handledBy: 'our code (exceptions.ts classifies it; flow.ts ends the login and drops the registration; an ID page or app client keeps it, renewal.property.test.ts)',
      run: registrationDropped('e6ref', 'e6-refresh'),
    },
    {
      row: 'E7 (F2): renewal invalid_client on a registered client -> Sign in again, registration dropped',
      handledBy: 'our code (exceptions.ts + flow.ts)',
      run: registrationDropped('e7client', 'e7-client'),
    },
    {
      row: 'E10: RFC 8414 redirects (302) -> never follows redirect, falls back to OIDC insertion',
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
      handledBy: 'our normaliser (strips body on 401) + SDK helper (discoverAuthorizationServerMetadata falls through)',
      run: async ({ w, fx }) => {
        const id = await signInAndLive(w, fx, 'e10401', 'e10-401')
        expect(fx.log.entries.some(e => e.path === '/.well-known/openid-configuration/e10-401')).toBe(true)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
      },
    },
    {
      row: 'E12: client_secret_post only -> uses body form for registered client and pre-registered app',
      handledBy: 'SDK helper (selectClientAuthMethod) + flow.ts (registrationMethod)',
      run: async ({ w, fx }) => {
        // Dynamic registration picks client_secret_post.
        const id = await signInAndLive(w, fx, 'e12reg', 'e12')
        advancePastExpiry(w, fx)
        expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
        expect(fx.as.tokenRequests.filter(t => t.profile === 'e12').every(t => t.authMethod === 'client_secret_post')).toBe(true)

        // Pre-registered app (method: null) also uses client_secret_post when registration refuses and falls through.
        const idApp = await prepFor(w, 'e12app', 'e12')
        await storeApp(w, idApp)
        const baseFetch = fx.fetch
        w.upstream = async req => (req.url.endsWith('/e12/register') ? Response.json({ error: 'invalid_client_metadata' }, { status: 400 }) : baseFetch(req))
        const prev = fx.as.tokenRequests.length
        const url = await authorizeUrl(w, idApp)
        const cb = await authorize(fx, url)
        expect(await complete(w, idApp, cb)).toEqual({ ok: true, value: { accountId: idApp } })
        expect(fx.as.tokenRequests.slice(prev).every(t => t.authMethod === 'client_secret_post')).toBe(true)
      },
    },
  ]

  for (const tc of rows) {
    it(`${tc.row} [${tc.handledBy}]`, async () => {
      const env = world()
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

  it('normaliseTokenBody refuses an expires_in or refresh_token it cannot read, never drops it', () => {
    const answer = (extra: Record<string, unknown>) => normaliseTokenBody(200, JSON.stringify({ access_token: 't1', ...extra }))
    for (const extra of [{ expires_in: 'soon' }, { expires_in: true }, { expires_in: {} }, { refresh_token: 7 }, { refresh_token: ['r'] }]) {
      expect(answer(extra), JSON.stringify(extra)).toEqual({ ok: false, status: 200, error: null })
    }
    for (const extra of [{ expires_in: null }, { expires_in: 0 }, { refresh_token: null }, { refresh_token: '' }]) {
      expect(answer(extra), JSON.stringify(extra)).toEqual({ ok: true, body: { access_token: 't1', token_type: 'Bearer' } })
    }
    expect(answer({ expires_in: '3600' })).toMatchObject({ ok: true, body: { expires_in: 3600 } })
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
