// A connection's sign-in, hub half (oauth/flow.ts), over real connection objects and the fixture
// login server, in plain Node. Every claim about what was sent is read from the fixtures' request log or the login
// server's own logs. Ways it can fail, written first (planted failures, and the brief's tests):
//  1. `iss` not compared when unadvertised (E11's trailing slash would pass); an error reply trusted; a doubled `iss`;
//  2. tokens saved before the check (a refused staged token would be stored);
//  3. the brand's return address used for an Inhouse start (or a caller's);
//  4. a client source out of order, a refused registration ending the start, `application_type` missing;
//  5. a changed issuer or endpoint, a disconnect or a rebind during a pending sign-in not stopping the save;
//  6. scopes from the resource metadata when the challenge names them, or more than 40;
//  7. a 403 `insufficient_scope` refreshed, re-signed or re-sent (step-up silent);
//  8. the state usable by another person or actor kind;
//  9. a refusal before the take answering one of the product's `PROVEN` codes;
// 10. a renewal bumping the generation or a renewal racing itself (two refreshes).
// Control for each "nothing happened": the same test shows the path that does happen (a clean sign-in in the same world).
import { describe, expect, it, vi } from 'vitest'
import { endpointBaseOf, FIXTURE_APP, issuerOf, type ProfileId } from '../../test/upstreams/mcp/as'
import { createMcpUpstream, mintTestCode, NOTES_TEST } from '../../test/upstreams/mcp/server'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { CallerScope } from '../index/contract'
import { parseKeyRing } from '../crypto/keyring'
import { open, seal } from '../crypto/envelope'
import { CLIENT_DOC_URL } from '../testing/fixtures/kit'
import { listConnectionTools, prepareConnection } from '../connections/gateway'
import { connectionHooks, objectOps } from '../connections/hooks'
import { rebound, type ConnectionRecord } from '../connections/record'
import { admin, ConnWorld, firstAdmin, RETURN, server } from '../connections/testing/kit'
import { buildRegistry } from '../registry/registry'
import * as G from './gateway'
import { clientIdPage, issRefusal, returnAddress, scopesFrom, signInCredential, withOfflineAccess, type StoredClients } from './flow'
import { MAX_SCOPES, TOKEN_TIMEOUT_MS } from './http'
import { ringJson } from '../signin/testing/kit'
import { authorize, codeOf, complete, ENDPOINT, guardConsole, prep, raw, refusedWith, removeViaGateway, signIn, signinDestinations, start, started, storeApp, world } from './testing/flow-kit'

guardConsole()

// The plain-Node build leaves the fixtures' manifests out (`__INHOUSE_HUB_TEST__` is false here); the sign-in reads them
// as the test bundle does, so a fixture server's pinned scopes (`scopes-pinned`) hold.
vi.mock('../connectors/mcp/manifests/index', async importOriginal => {
  const real = await importOriginal<typeof import('../connectors/mcp/manifests/index')>()
  const { FIXTURE_MANIFESTS } = await import('../connectors/mcp/manifests/fixtures')
  return { ...real, loadManifests: async () => [...real.MANIFESTS, ...FIXTURE_MANIFESTS] }
})

describe('a clean sign-in (control for every refusal below)', () => {
  it('starts, returns, checks the staged tokens and saves them: needs_review, a new generation, nothing printed', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'notesstd', signinDestinations('std'))
    const before = raw(w, id)
    const s = started(await start(w, id))
    expect(s.host).toBe(HOSTS.login)
    const u = new URL(s.authorizeUrl)
    expect(`${u.origin}${u.pathname}`).toBe(`${endpointBaseOf('std')}/authorize`)
    // Registration is offered, so the client is the one it registered (before our ID page, which `std` also takes).
    expect(u.searchParams.get('client_id')).toMatch(/^std-client-/)
    expect(u.searchParams.get('redirect_uri')).toBe(RETURN)
    expect(u.searchParams.get('resource')).toBe(ENDPOINT('std'))
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    const cb = await authorize(fx, s.authorizeUrl)
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    const after = raw(w, id)
    expect(after.state).toBe('needs_review')
    expect(after.generation).toBe(before.generation + 1)
    expect(after.token).not.toBeNull()
    expect(after.refresh).not.toBeNull()
    // The code went only to the token endpoint, with `resource`, and the check listed with the token.
    expect(fx.as.tokenRequests).toEqual([{ profile: 'std', grant: 'authorization_code', authMethod: 'client_secret_post', resourceSent: true, outcome: 'ok' }])
    // The access token went only to the endpoint, and nothing asked the endpoint without it.
    const modern = fx.log.entries.filter(e => e.host === HOSTS.modern)
    const bearers = modern.filter(e => e.credential === 'bearer')
    expect(bearers.length).toBeGreaterThan(0)
    expect(new Set(bearers.map(e => e.path))).toEqual(new Set(['/as/std/mcp']))
    expect(fx.log.entries.filter(e => e.credential === 'bearer' && e.host !== HOSTS.modern)).toEqual([])
    expect(modern.filter(e => e.credential === 'none' && e.path === '/as/std/mcp' && e.seq > bearers[0]!.seq)).toEqual([])
    expect(fx.log.entries.some(e => e.rpc === 'tools/call')).toBe(false)
  })
})

describe('where the client comes from, in order (N40)', () => {
  it('registration before our ID page when a server offers both (Airtable turns the page away only after the login)', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'both', signinDestinations('std'))
    const s = started(await start(w, id))
    expect(fx.as.registrations).toEqual([{ profile: 'std', applicationType: 'web', outcome: 'created' }])
    expect(fx.as.clientDocFetches).toEqual([])
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toMatch(/^std-client-/)
  })

  it('our ID page when the server takes it and offers no registration', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'cimd', signinDestinations('cimd-only', { registration: null }))
    const probes: URL[] = []
    const base = fx.fetch
    w.upstream = async req => {
      if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/cimd-only/authorize')) probes.push(new URL(req.url))
      return base(req)
    }
    const s = started(await start(w, id))
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toBe(CLIENT_DOC_URL)
    // The hub's probe of the authorize address took its own state and challenge: the browser's are used once, by it.
    const sent = new URL(s.authorizeUrl).searchParams
    expect(probes).toHaveLength(1)
    expect(probes[0]!.searchParams.get('state')).not.toBe(sent.get('state'))
    expect(probes[0]!.searchParams.get('code_challenge')).not.toBe(sent.get('code_challenge'))
    w.upstream = base
    const cb = await authorize(fx, s.authorizeUrl)
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    expect(fx.as.registrations).toEqual([])
    // Read twice: once when the start asks the authorize address whether it takes our client, once at the sign-in itself.
    expect(fx.as.clientDocFetches.map(f => f.outcome)).toEqual(['ok', 'ok'])
  })

  it('a registration refused falls through to our ID page where the server takes it', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'regrefusedcimd', signinDestinations('reg-refused-cimd'))
    const s = started(await start(w, id))
    expect(fx.as.registrations).toEqual([{ profile: 'reg-refused-cimd', applicationType: 'web', outcome: 'refused' }])
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toBe(CLIENT_DOC_URL)
  })

  it('registration when there is no ID page: application_type "web" and both return addresses; then that registration is reused for this issuer', async () => {
    const { w, fx } = world()
    let registered: Record<string, unknown> | null = null
    const base = fx.fetch
    w.upstream = async req => {
      if (req.url === `${endpointBaseOf('reg-only')}/register`) registered = (await req.clone().json()) as Record<string, unknown>
      return base(req)
    }
    const id = await prep(w, 'regonly', signinDestinations('reg-only'))
    await signIn(w, fx, id)
    expect(fx.as.registrations).toEqual([{ profile: 'reg-only', applicationType: 'web', outcome: 'created' }])
    expect(registered).toMatchObject({ application_type: 'web', redirect_uris: [RETURN], client_name: 'Inhouse' })
    // Saved for this issuer: the next start uses it and registers nothing.
    const s = started(await start(w, id))
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toMatch(/^reg-only-client-/)
    expect(fx.as.registrations).toHaveLength(1)
  })

  it('a saved registration made for another return address registers again (the brand\'s host moved)', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'regmoved', signinDestinations('reg-only'))
    await signIn(w, fx, id)
    const first = new URL(started(await start(w, id)).authorizeUrl).searchParams.get('client_id')
    expect(fx.as.registrations).toHaveLength(1)
    w.connectReturn = 'https://moved.example.com/api/connect/callback'
    const u = new URL(started(await start(w, id)).authorizeUrl)
    expect(fx.as.registrations).toHaveLength(2)
    expect(u.searchParams.get('client_id')).not.toBe(first)
    expect(u.searchParams.get('redirect_uri')).toBe('https://moved.example.com/api/connect/callback')
  })

  it('a registration offered and refused falls through to the app an Admin registered', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'regrefused', signinDestinations('reg-refused'))
    await storeApp(w, id)
    const s = started(await start(w, id))
    expect(fx.as.registrations).toEqual([{ profile: 'reg-refused', applicationType: 'web', outcome: 'refused' }])
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toBe(FIXTURE_APP.clientId)
    const cb = await authorize(fx, s.authorizeUrl)
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    expect(fx.as.tokenRequests.at(-1)).toMatchObject({ authMethod: 'client_secret_basic', outcome: 'ok' })
  })

  it('no source at all is `no_client`, and nothing is written', async () => {
    const { w } = world()
    const id = await prep(w, 'noreg', signinDestinations('noreg'))
    const before = raw(w, id)
    expect(refusedWith(await start(w, id))).toBe('no_client')
    expect(raw(w, id)).toEqual(before)
  })

  it('our ID page turned away and nothing else offered: `client_not_accepted` before anyone leaves, never `no_client`, nothing written', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'cimdawaynoreg', signinDestinations('cimd-away-noreg', { registration: null }))
    const before = raw(w, id)
    expect(refusedWith(await start(w, id))).toBe('client_not_accepted')
    expect(fx.as.clientDocFetches.map(f => f.outcome)).toEqual(['turned_away'])
    expect(raw(w, id)).toEqual(before)
  })

  it('our ID page turned away, but an Admin registered an app: that app is used', async () => {
    const { w } = world()
    const id = await prep(w, 'cimdawayapp', signinDestinations('cimd-away-noreg', { registration: null }))
    await storeApp(w, id)
    const s = started(await start(w, id))
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toBe(FIXTURE_APP.clientId)
  })

  it('an authorize address that answers a login page (or anything but a client refusal) keeps our ID page', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'cimdpage', signinDestinations('cimd-only', { registration: null }))
    const base = fx.fetch
    w.upstream = async req => (req.method === 'GET' && new URL(req.url).pathname.endsWith('/cimd-only/authorize') ? new Response('<html>log in</html>', { status: 400, headers: { 'Content-Type': 'text/html' } }) : base(req))
    const s = started(await start(w, id))
    expect(new URL(s.authorizeUrl).searchParams.get('client_id')).toBe(CLIENT_DOC_URL)
    expect(fx.as.registrations).toEqual([])
  })

  it('a registration saved for one issuer is never used at another', async () => {
    const { w } = world()
    const id = await prep(w, 'otherreg', signinDestinations('noreg'))
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const clients: StoredClients = { v: 1, registered: { issuer: issuerOf('reg-only'), clientId: 'reg-only-client-9999', clientSecret: 's', authMethod: 'client_secret_basic', expiresAtMs: null }, app: null }
    w.store(id).put('record', { ...raw(w, id), client: await seal(ring.ring, id, 'client', JSON.stringify(clients)) })
    expect(refusedWith(await start(w, id))).toBe('no_client')
  })
})

describe('iss (MCP authorization "Authorization Response Validation", RFC 9207)', () => {
  const rows: { profile: ProfileId; want: 'ok' | 'issuer_mismatch'; row: string }[] = [
    { profile: 'std', want: 'ok', row: 'advertised, present, equal' },
    { profile: 'iss-absent', want: 'issuer_mismatch', row: 'advertised, absent: refused' },
    { profile: 'iss-quiet', want: 'ok', row: 'not advertised, absent: proceed' },
    { profile: 'e11', want: 'issuer_mismatch', row: 'not advertised, present, a trailing slash: compared, refused (E11 never ignored)' },
    { profile: 'e11-match', want: 'ok', row: 'not advertised, present, equal: proceed' },
  ]
  for (const { profile, want, row } of rows) {
    it(`success reply, ${row}`, async () => {
      const { w, fx } = world()
      const id = await prep(w, `iss${profile.replaceAll('-', '')}`.slice(0, 24), signinDestinations(profile))
      const s = started(await start(w, id))
      const cb = await authorize(fx, s.authorizeUrl)
      const r = await complete(w, id, cb)
      if (want === 'ok') expect(r).toEqual({ ok: true, value: { accountId: id } })
      else {
        expect(refusedWith(r)).toBe('issuer_mismatch')
        // Nothing from the reply was used: the code never reached the token endpoint.
        expect(fx.as.tokenRequests).toEqual([])
        expect(raw(w, id).token).toBeNull()
      }
    })
  }

  it('an advertised issuer with another value present is refused before the exchange', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'isswrong', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    expect(refusedWith(await complete(w, id, cb, { iss: [`${issuerOf('std')}/`] }))).toBe('issuer_mismatch')
    expect(fx.as.tokenRequests).toEqual([])
  })

  it('a doubled iss is refused after the take (the state is spent), even when both values match', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'issdouble', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    expect(refusedWith(await complete(w, id, cb, { iss: [issuerOf('std'), issuerOf('std')] }))).toBe('issuer_mismatch')
    expect(codeOf(await complete(w, id, cb))).toBe('state_invalid')
    expect(fx.as.tokenRequests).toEqual([])
  })

  it('a malformed or missing iss is invalid_args before the take: the state still works after', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'issmalformed', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    for (const over of [{ iss: [] }, { iss: [42] }, { iss: 'x' }, { iss: ['a', 'b', 'c', 'd', 'e'] }, { iss: undefined }]) {
      expect(codeOf(await complete(w, id, cb, over)), JSON.stringify(over)).toBe('invalid_args')
    }
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
  })

  it('an error reply: a wrong iss is refused and nothing from it is used; a matching one answers the account', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'isserror', signinDestinations('iss-error-mismatch'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    expect(cb.searchParams.get('error')).toBe('access_denied')
    const r = await w.core(id).failConnect({ state: cb.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: cb.searchParams.getAll('iss') })
    expect(refusedWith(r)).toBe('issuer_mismatch')
    expect(JSON.stringify(r)).not.toContain('UPSTREAM TEXT')
    // Control: an error reply whose iss matches.
    const id2 = await prep(w, 'isserrorok', signinDestinations('std'))
    const s2 = new URL(started(await start(w, id2)).authorizeUrl)
    expect(await w.core(id2).failConnect({ state: s2.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })).toEqual({ ok: true, value: { accountId: id2 } })
    // Advertised and absent on an error reply: refused too.
    const id3 = await prep(w, 'isserrorabsent', signinDestinations('std'))
    const s3 = new URL(started(await start(w, id3)).authorizeUrl)
    expect(refusedWith(await w.core(id3).failConnect({ state: s3.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: null }))).toBe('issuer_mismatch')
    expect(raw(w, id).token).toBeNull()
  })

  it('a refused sign-in on a connection with no login is kept as its last error, and the same connection stays waiting', async () => {
    const { w, fx } = world()
    // The login server's error reply.
    const id = await prep(w, 'refusedreply', signinDestinations('std'))
    const s = new URL(started(await start(w, id)).authorizeUrl)
    expect(raw(w, id).lastError).toBeNull()
    expect(await w.core(id).failConnect({ state: s.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })).toEqual({ ok: true, value: { accountId: id } })
    expect(raw(w, id)).toMatchObject({ state: 'waiting_signin', token: null, lastError: { code: 'connect_refused' } })
    // The refusal is no failed list: the tools answer is what it was before (no tools yet), never that failure.
    expect(await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).toMatchObject({ ok: true, value: { tools: [] } })
    // A token the product can't use (DPoP), refused at the return.
    const id2 = await prep(w, 'refuseddpop', signinDestinations('e2-dpop'))
    const cb = await authorize(fx, started(await start(w, id2)).authorizeUrl)
    expect(refusedWith(await complete(w, id2, cb))).toBe('signin_refused')
    expect(raw(w, id2)).toMatchObject({ state: 'waiting_signin', token: null, lastError: { code: 'connect_refused' } })
    // A wrong iss is a refused sign-in too.
    const id3 = await prep(w, 'refusediss', signinDestinations('std'))
    const s3 = new URL(started(await start(w, id3)).authorizeUrl)
    expect(refusedWith(await w.core(id3).failConnect({ state: s3.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: ['https://other.example'] }))).toBe('issuer_mismatch')
    expect(raw(w, id3).lastError).toMatchObject({ code: 'connect_refused' })
  })

  it('a refused sign-in over a login that works leaves it as it was, and a clean sign-in clears the refusal', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'refusedlive', signinDestinations('std'))
    await signIn(w, fx, id)
    expect(raw(w, id).lastError).toBeNull()
    const s = new URL(started(await start(w, id)).authorizeUrl)
    await w.core(id).failConnect({ state: s.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })
    expect(raw(w, id).lastError).toBeNull()
    // Control: with no login, the refusal is kept, then a sign-in that works clears it.
    const id2 = await prep(w, 'refusedthenok', signinDestinations('std'))
    const s2 = new URL(started(await start(w, id2)).authorizeUrl)
    await w.core(id2).failConnect({ state: s2.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })
    expect(raw(w, id2).lastError).not.toBeNull()
    await signIn(w, fx, id2)
    expect(raw(w, id2)).toMatchObject({ lastError: null })
    expect(raw(w, id2).token).not.toBeNull()
  })

  it('the rule itself, plain string compare', () => {
    const item = { issuer: 'https://login.example.com/t', issSupported: false }
    expect(issRefusal(item, null)).toBeNull()
    expect(issRefusal({ ...item, issSupported: true }, null)).not.toBeNull()
    expect(issRefusal(item, ['https://login.example.com/t'])).toBeNull()
    for (const v of ['https://login.example.com/t/', 'https://LOGIN.example.com/t', 'https://login.example.com:443/t', ' https://login.example.com/t']) expect(issRefusal(item, [v]), v).not.toBeNull()
  })
})

describe('the record moving during a pending sign-in', () => {
  it('a disconnect between start and return: connect_stale, and the code never reaches the token endpoint', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'disconnect', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    expect(codeOf(await w.core(id).disconnect(id))).toBe('ok')
    expect(codeOf(await complete(w, id, cb))).toBe('connect_stale')
    expect(fx.as.tokenRequests).toEqual([])
    expect(raw(w, id).token).toBeNull()
  })

  it('a changed issuer or endpoint (a rebind, a new generation) between start and return: connect_stale, nothing exchanged', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'rebind', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    const r = raw(w, id)
    w.store(id).put('record', rebound(r, { ...r.binding, destinations: signinDestinations('reg-only') }))
    expect(codeOf(await complete(w, id, cb))).toBe('connect_stale')
    expect(fx.as.tokenRequests).toEqual([])
  })

  it('a disconnect while the check runs: the staged tokens are dropped and revoked, never saved', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'midcheck', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    const base = fx.fetch
    w.upstream = async req => {
      if (req.headers.get('Authorization')?.startsWith('Bearer ')) await w.core(id).disconnect(id)
      return base(req)
    }
    expect(codeOf(await complete(w, id, cb))).toBe('connect_stale')
    expect(raw(w, id).token).toBeNull()
    expect(raw(w, id).state).toBe('waiting_signin')
    expect(fx.as.revoked.length).toBeGreaterThan(0)
  })

  it('metadata that no longer matches what was confirmed refuses the start: issuer, token or authorize address', async () => {
    const { w, fx } = world()
    for (const [slug, over] of [
      ['chgissuer', { issuer: issuerOf('reg-only') }],
      ['chgtoken', { token: `${endpointBaseOf('reg-only')}/token` }],
      ['chgauthorize', { authorize: `${endpointBaseOf('reg-only')}/authorize` }],
    ] as const) {
      const id = await prep(w, slug, signinDestinations('std', over))
      expect(refusedWith(await start(w, id)), slug).toBe('signin_changed')
    }
    expect(fx.as.tokenRequests).toEqual([])
  })
})

describe('who signs in, and where they come back', () => {
  it('the return address is the hub\'s one configured address, whichever Admin starts', async () => {
    const { w } = world()
    const id = await prep(w, 'byactor', signinDestinations('std'))
    expect(new URL(started(await start(w, id, firstAdmin)).authorizeUrl).searchParams.get('redirect_uri')).toBe(RETURN)
    expect(new URL(started(await start(w, id, admin)).authorizeUrl).searchParams.get('redirect_uri')).toBe(RETURN)
    expect(returnAddress(RETURN)).toBe(RETURN)
    expect(clientIdPage(RETURN)).toBe('https://brand.example.com/oauth/client.json')
    expect(returnAddress('http://brand.example.com/api/connect/callback')).toBeNull()
    // Only the product's callback path: a mistyped value (a bare origin, another path) is no address at all.
    for (const back of ['https://brand.example.com', 'https://brand.example.com/', 'https://brand.example.com/api/connect', 'https://brand.example.com/api/connect/callback/', 'https://brand.example.com/API/connect/callback', null, undefined, 7]) {
      expect(returnAddress(back)).toBeNull()
      expect(clientIdPage(back)).toBeNull()
    }
  })

  it('an Admin signs in, start to return; the state binds the member who started it', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'adminsignin', signinDestinations('std'))
    await signIn(w, fx, id, admin)
    expect(raw(w, id).state).toBe('needs_review')
    expect(raw(w, id).token).not.toBeNull()
    // An Admin's start finished by another Admin spends the state and saves nothing.
    const other = await prep(w, 'adminother', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, other, admin)).authorizeUrl)
    expect(codeOf(await complete(w, other, cb, { memberId: firstAdmin.memberId }))).toBe('state_invalid')
    expect(raw(w, other).token).toBeNull()
  })

  it('no return address configured: no sign-in starts, and our ID page isn\'t offered', async () => {
    const { w } = world()
    w.connectReturn = null
    const id = await prep(w, 'noreturn', signinDestinations('std'))
    for (const who of [admin, firstAdmin]) {
      expect(await start(w, id, who)).toEqual({ ok: false, error: { code: 'not_configured', message: expect.stringContaining('return_address') } })
    }
  })

  it('the state binds the person: another member spends it and gets nothing', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'person', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    expect(codeOf(await complete(w, id, cb, { memberId: 'mem_someone_else' }))).toBe('state_invalid')
    expect(codeOf(await complete(w, id, cb))).toBe('state_invalid')
    expect(fx.as.tokenRequests).toEqual([])
  })
})

describe('staged, then saved (N40)', () => {
  it('a staged token the check refuses is dropped (revoked), never saved', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'staged', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    const base = fx.fetch
    w.upstream = async req => (req.headers.get('Authorization')?.startsWith('Bearer ') ? new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }) : base(req))
    const before = raw(w, id)
    expect(refusedWith(await complete(w, id, cb))).toBe('credential_rejected')
    // Nothing saved: only the refusal itself is kept (`lastError`).
    expect(raw(w, id)).toEqual({ ...before, lastError: { code: 'connect_refused', atMs: expect.any(Number) } })
    expect(fx.as.revoked).toHaveLength(2)
  })

  it('no list is sent to the server without the staged token: one that also answers with none is connected', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'openanon', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    const base = fx.fetch
    const bare: string[] = []
    w.upstream = async req => {
      if (req.method === 'POST' && req.url.startsWith(ENDPOINT('std')) && !req.headers.get('Authorization')) bare.push(req.url)
      return base(req)
    }
    expect(await complete(w, id, cb)).toMatchObject({ ok: true })
    expect(raw(w, id).token).not.toBeNull()
    expect(bare).toEqual([])
  })

  it('a list that fails for a reason that says nothing of the token keeps the sign-in: the review lists again', async () => {
    const answers: [string, () => Response, string][] = [
      ['503', () => new Response('busy', { status: 503 }), 'unreachable'],
      ['429', () => new Response('slow down', { status: 429, headers: { 'Retry-After': '1' } }), 'rate_limited'],
      ['400 JSON-RPC', () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'internal' } }, { status: 400 }), 'server_refused'],
      ['not JSON', () => new Response('<html>oops</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), 'list_unreadable'],
    ]
    for (const [label, answer, review] of answers) {
      const { w, fx } = world()
      const id = await prep(w, `keep${answers.findIndex(a => a[0] === label)}x`, signinDestinations('std'))
      const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
      const base = fx.fetch
      w.upstream = async req => (req.headers.get('Authorization')?.startsWith('Bearer ') ? answer() : base(req))
      expect(await complete(w, id, cb), label).toMatchObject({ ok: true })
      expect([raw(w, id).token !== null, raw(w, id).state], label).toEqual([true, 'needs_review'])
      expect(fx.as.revoked, label).toEqual([])
      expect(refusedWith(await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })), label).toBe(review)
    }
  })

  it('a person who grants less than was asked still connects (optional scopes left out on the consent page): the login holds the grant', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'narrow', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    const base = fx.fetch
    w.upstream = async req => {
      const res = await base(req)
      if (!req.url.endsWith('/std/token')) return res
      const body = (await res.json()) as Record<string, unknown>
      return Response.json({ ...body, scope: 'other:scope' })
    }
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    const after = raw(w, id)
    expect(after.state).toBe('needs_review')
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const opened = await open(ring.ring, id, 'token', after.token!)
    if (!opened.ok) throw new Error('token')
    expect((JSON.parse(opened.plaintext) as { scopes: string[] }).scopes).toEqual(['other:scope'])
  })

  it('a server whose manifest pins its scopes must grant exactly them: less is scope_mismatch, dropped', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'pinnednarrow', signinDestinations('scopes-pinned'))
    const s = started(await start(w, id))
    // Exactly the manifest's, though this login server lists `offline_access` too.
    expect(new URL(s.authorizeUrl).searchParams.get('scope')).toBe('notes:read notes:write')
    const cb = await authorize(fx, s.authorizeUrl)
    const base = fx.fetch
    w.upstream = async req => {
      const res = await base(req)
      if (!req.url.endsWith('/scopes-pinned/token')) return res
      const body = (await res.json()) as Record<string, unknown>
      return Response.json({ ...body, scope: 'notes:read' })
    }
    expect(codeOf(await complete(w, id, cb))).toBe('scope_mismatch')
    expect(raw(w, id).token).toBeNull()
  })

  it('a manifest that pins its scopes asks exactly them, whatever a refused call left remembered', async () => {
    const { w } = world()
    const id = await prep(w, 'pinnedstep', signinDestinations('scopes-pinned'))
    w.store(id).put('record', { ...raw(w, id), stepUp: ['notes:admin'] })
    expect(new URL(started(await start(w, id)).authorizeUrl).searchParams.get('scope')).toBe('notes:read notes:write')
  })
})

describe('scopes (N40): the challenge first, else the resource metadata, at most 40', () => {
  it('the challenge names notes:read: that is what is asked', async () => {
    const { w } = world()
    const id = await prep(w, 'scopes', signinDestinations('std'))
    expect(new URL(started(await start(w, id)).authorizeUrl).searchParams.get('scope')).toBe('notes:read')
  })

  it('a login server that lists offline_access gets it asked too, with consent; one that doesn\'t, doesn\'t', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'offline', signinDestinations('offline'))
    const url = new URL(started(await start(w, id)).authorizeUrl)
    expect(url.searchParams.get('scope')).toBe('notes:read offline_access')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(await complete(w, id, await authorize(fx, url.href))).toMatchObject({ ok: true })
    const plain = new URL(started(await start(w, await prep(w, 'notoffline', signinDestinations('std')))).authorizeUrl)
    expect(plain.searchParams.get('scope')).toBe('notes:read')
    expect(plain.searchParams.get('prompt')).toBeNull()
  })

  it('offline_access: added only beside another scope, once, and never past 40', () => {
    expect(withOfflineAccess(['a'], ['a', 'offline_access'])).toEqual(['a', 'offline_access'])
    expect(withOfflineAccess(['a', 'offline_access'], ['offline_access'])).toEqual(['a', 'offline_access'])
    expect(withOfflineAccess([], ['offline_access'])).toEqual([])
    expect(withOfflineAccess(['a'], ['a'])).toEqual(['a'])
    expect(withOfflineAccess(['a'], undefined)).toEqual(['a'])
    expect(withOfflineAccess(['a'], 'offline_access')).toEqual(['a'])
    const full = Array.from({ length: MAX_SCOPES }, (_, i) => `s${i}`)
    expect(withOfflineAccess(full, ['offline_access'])).toEqual(full)
  })

  it('the rule', () => {
    expect(scopesFrom('a b a', ['x'])).toEqual(['a', 'b'])
    expect(scopesFrom(undefined, ['x', 'y'])).toEqual(['x', 'y'])
    expect(scopesFrom('  ', ['x'])).toEqual(['x'])
    expect(scopesFrom(undefined, undefined)).toEqual([])
    const many = Array.from({ length: 50 }, (_, i) => `s${i}`)
    expect(scopesFrom(many.join(' '), undefined)).toEqual(many.slice(0, MAX_SCOPES))
    expect(scopesFrom('ok "quoted" back\\slash', undefined)).toEqual(['ok'])
  })
})

describe('using the login: renewal, step-up and revocation', () => {
  it('an expired token is renewed once for two calls at once, saved at once, and the generation is unchanged', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'renew', signinDestinations('std'))
    await signIn(w, fx, id)
    const signed = raw(w, id)
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    const [a, b] = await Promise.all([w.core(id).connectionCall(id, { kind: 'list' }), w.core(id).connectionCall(id, { kind: 'list' })])
    expect(a.ok && b.ok, JSON.stringify([a, b])).toBe(true)
    expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token')).toEqual([{ profile: 'std', grant: 'refresh_token', authMethod: 'client_secret_post', resourceSent: true, outcome: 'ok' }])
    const renewed = raw(w, id)
    expect(renewed.generation).toBe(signed.generation)
    expect(renewed.policyRev).toBe(signed.policyRev)
    expect(renewed.token).not.toEqual(signed.token)
    expect(renewed.refresh).not.toEqual(signed.refresh)
  })

  it('a renewal refused invalid_grant ends the login: sign_in_again, both tokens dropped, the call refused credentials_rejected', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'grantover', signinDestinations('e7-grant'))
    await signIn(w, fx, id)
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    const r = raw(w, id)
    expect(r.state).toBe('sign_in_again')
    expect(r.token).toBeNull()
    expect(r.refresh).toBeNull()
  })

  it('a 403 insufficient_scope is answered scope_mismatch: no refresh, no new sign-in, no second send (step-up never silent)', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'stepup', signinDestinations('std'))
    await signIn(w, fx, id)
    const r = raw(w, id)
    // A confirmed read of notes_write, which needs notes:write (the login holds notes:read only).
    w.hooks.beforeCall = () => null
    const tool = { name: 'notes_write', hubName: 'stepup_notes_write', title: null, description: 'x', inputSchema: { type: 'object' }, readOnlyHint: null, defHash: 'a'.repeat(64), mode: 'read' as const, confirmedHash: 'a'.repeat(64), confirmedGen: r.generation, hidden: null }
    w.store(id).put('record', { ...r, state: 'live', tools: [tool], policyRev: r.policyRev + 1 })
    const tokensBefore = fx.as.tokenRequests.length
    const out = await w.core(id).connectionCall(id, { kind: 'read', tool: 'notes_write', args: { text: 'x' } })
    expect(out).toMatchObject({ ok: false, error: { code: 'scope_mismatch' } })
    expect(fx.as.tokenRequests).toHaveLength(tokensBefore)
    expect(fx.log.entries.filter(e => e.rpc === 'tools/call')).toHaveLength(1)
    expect(raw(w, id).token).toEqual(r.token)
  })

  it('the scope a 403 named is remembered, and the next sign-in asks it beside the rest (step-up), once', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'stepask', signinDestinations('std'))
    await signIn(w, fx, id)
    const r = raw(w, id)
    w.hooks.beforeCall = () => null
    const tool = { name: 'notes_write', hubName: 'stepask_notes_write', title: null, description: 'x', inputSchema: { type: 'object' }, readOnlyHint: null, defHash: 'a'.repeat(64), mode: 'read' as const, confirmedHash: 'a'.repeat(64), confirmedGen: r.generation, hidden: null }
    w.store(id).put('record', { ...r, state: 'live', tools: [tool], policyRev: r.policyRev + 1 })
    for (let i = 0; i < 2; i++) expect(await w.core(id).connectionCall(id, { kind: 'read', tool: 'notes_write', args: { text: 'x' } })).toMatchObject({ ok: false, error: { code: 'scope_mismatch' } })
    expect(raw(w, id).stepUp).toEqual(['notes:write'])
    // Nothing else moved: the login, its tokens and the generation stay; a person signs in again for the wider grant.
    expect(raw(w, id)).toMatchObject({ state: 'live', token: r.token, generation: r.generation })
    const url = new URL(started(await start(w, id)).authorizeUrl)
    expect(url.searchParams.get('scope')).toBe('notes:read notes:write')
  })

  it('a remove revokes both tokens at the server\'s revocation address', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'revoke', signinDestinations('std'))
    await signIn(w, fx, id)
    expect(await w.core(id).removeConnection(id)).toMatchObject({ ok: true, value: { revoked: true } })
    expect(fx.as.revoked).toHaveLength(2)
  })
})

describe('#686: a forged state never answers a code that proves the account', () => {
  // The product's PROVEN list (server/api/connect.ts): a code the hub gives only after it took the state.
  const PROVEN = ['not_configured', 'key_unavailable', 'upstream_rejected', 'upstream_unavailable', 'rate_limited', 'connect_refused', 'client_fault', 'workspace_mismatch', 'scope_mismatch', 'connect_stale']

  function gatewayDeps(w: ConnWorld): G.ConnectDeps {
    return {
      registry: buildRegistry(w.modules),
      isConfigured: () => true,
      signIn: accountId => w.core(accountId) as unknown as G.ConnectStub,
    }
  }

  it('through the gateway: every new refusal, a real connection prefix, no pending item', async () => {
    const { w } = world()
    const id = await prep(w, 'forged', signinDestinations('std'))
    const forged = `${Buffer.from(id).toString('base64url')}.${Buffer.alloc(32, 7).toString('base64url')}`
    const scope: CallerScope = server
    const base = { state: forged, code: 'c', memberId: firstAdmin.memberId }
    const variants: Record<string, unknown>[] = [
      { ...base, iss: null },
      { ...base, iss: [issuerOf('std'), issuerOf('std')] },
      { ...base, iss: ['https://elsewhere.example.com'] },
      { ...base },
      { ...base, iss: [] },
      { ...base, iss: [7] },
    ]
    for (const v of variants) {
      const c = await G.completeConnect(gatewayDeps(w), scope, v as never)
      expect(PROVEN, JSON.stringify(v)).not.toContain(codeOf(c))
      expect(['invalid_args', 'state_invalid']).toContain(codeOf(c))
      const f = await G.failConnect(gatewayDeps(w), scope, { ...(v as object), error: 'access_denied' } as never)
      expect(f.ok ? (f.value.accountId === null ? 'null' : 'account') : f.error.code, JSON.stringify(v)).toMatch(/^(null|invalid_args)$/)
    }
  })

  it('Slack\'s path takes the field too: a missing one is invalid_args before its state is read', async () => {
    const { w } = world()
    const forged = `${Buffer.from('slack:workspace').toString('base64url')}.${Buffer.alloc(32, 7).toString('base64url')}`
    expect(codeOf(await G.completeConnect(gatewayDeps(w), server, { state: forged, code: 'c', memberId: firstAdmin.memberId } as never))).toBe('invalid_args')
    expect(codeOf(await G.completeConnect(gatewayDeps(w), server, { state: forged, code: 'c', memberId: firstAdmin.memberId, iss: null }))).toBe('state_invalid')
  })
})

describe('done when: the notes fixture connects on the new path from a pasted address, with no code change', () => {
  it('detect, prepare, sign in, check, list: the generic path end to end', async () => {
    const notes = createMcpUpstream('notes')
    const w = new ConnWorld(notes.fetch)
    w.ops = objectOps
    w.hooks = { ...connectionHooks }
    const url = `https://${NOTES_TEST.mcpHost}/mcp`
    const found = await w.deps().hooks.detectConnection({ deps: w.deps() }, { actor: firstAdmin, url })
    expect(found.ok && found.value.outcome, JSON.stringify(found)).toBe('signin')
    if (!found.ok) return
    const prepared = await prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'notes', binding: { transport: 'https', path: 'signin', destinations: found.value.destinations, settings: {} } })
    expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
    const id = 'mcp:notes'
    const s = started(await start(w, id))
    const minted = await mintTestCode(s.authorizeUrl, { scope: [] })
    const cb = new URL(minted.callbackUrl)
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    expect(raw(w, id).state).toBe('needs_review')
    const listed = await w.core(id).connectionCall(id, { kind: 'list' })
    expect(listed.ok && listed.value.kind === 'list' ? listed.value.tools.map(t => t.name).slice(0, 3) : listed).toEqual(['notes_search', 'notes_read', 'notes_delete'])
  })
})

describe('#795 round 1: what a review found', () => {
  it('a revocation address that never answers can\'t hold a remove: each POST gives up at the deadline, revoked false, the index entry goes', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'hangrevoke', signinDestinations('std'))
    await signIn(w, fx, id)
    const arrived: (() => void)[] = []
    const arrivals = [0, 1].map(() => new Promise<void>(r => arrived.push(r)))
    let n = 0
    const base = fx.fetch
    w.upstream = async req => {
      if (!req.url.endsWith('/std/revoke')) return base(req)
      arrived[n++]?.()
      return new Promise<Response>((_, reject) => req.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const removing = removeViaGateway(w, id)
      for (const a of arrivals) {
        await a
        await vi.advanceTimersByTimeAsync(TOKEN_TIMEOUT_MS)
      }
      expect(await removing).toEqual({ ok: true, value: { revoked: false, generation: 3 } })
    } finally {
      vi.useRealTimers()
    }
    const listed = await w.index().indexList()
    expect(listed.ok && listed.value.map(e => e.accountId)).not.toContain(id)
  })

  for (const how of ['remove', 'rebind'] as const) {
    it(`a ${how} during the check: the staged tokens are revoked at the binding the sign-in used, nothing saved`, async () => {
      const { w, fx } = world()
      const id = await prep(w, `mid${how}`, signinDestinations('std'))
      const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
      const base = fx.fetch
      let moved = false
      w.upstream = async req => {
        if (!moved && req.headers.get('Authorization')?.startsWith('Bearer ')) {
          moved = true
          if (how === 'remove') await w.core(id).removeConnection(id)
          else {
            const r = raw(w, id)
            w.store(id).put('record', rebound(r, { ...r.binding, destinations: signinDestinations('reg-only') }))
          }
        }
        return base(req)
      }
      expect(codeOf(await complete(w, id, cb))).toBe('connect_stale')
      expect(fx.as.revoked).toHaveLength(2)
      const issued = [...fx.as.tokens.keys()]
      expect(issued.every(t => fx.as.introspect(t) === null)).toBe(true)
      const r = w.raw(id) as ConnectionRecord & { removed?: boolean }
      if (!r.removed) expect(r.token).toBeNull()
    })
  }

  it('a key rotation while a renewal is in flight keeps the rotated refresh token: the next renewal still holds the login', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'rotmid', signinDestinations('std'))
    await signIn(w, fx, id)
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    w.ringJson = ringJson(['k1', 'k2'], 'k2', new Map([['k1', JSON.parse(w.ringJson).keys.k1]]))
    const base = fx.fetch
    let rotated = false
    w.upstream = async req => {
      const isRefresh = req.url.endsWith('/std/token') && (await req.clone().text()).includes('grant_type=refresh_token')
      if (isRefresh && !rotated) {
        rotated = true
        await w.core(id).reencrypt(id)
      }
      return base(req)
    }
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    const second = await w.core(id).connectionCall(id, { kind: 'list' })
    expect(second.ok, JSON.stringify(second)).toBe(true)
    expect(raw(w, id).state).not.toBe('sign_in_again')
    expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').map(t => t.outcome)).toEqual(['ok', 'ok'])
  })

  it('a call that read the record before a renewal and reaches credentialFor after it doesn\'t renew again', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'racey', signinDestinations('std'))
    await signIn(w, fx, id)
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    let n = 0
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    w.hooks.credentialFor = async ctx => {
      n++
      if (n === 2) await gate
      return signInCredential(ctx)
    }
    const a = w.core(id).connectionCall(id, { kind: 'list' })
    const b = w.core(id).connectionCall(id, { kind: 'list' })
    const ra = await a
    release()
    const rb = await b
    expect(ra.ok && rb.ok, JSON.stringify([ra, rb])).toBe(true)
    expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token')).toHaveLength(1)
  })

  it('a stop the SDK swallows (an oversized resource metadata) is answered as itself, and nothing more is fetched', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'bigprm', signinDestinations('std'))
    const base = fx.fetch
    w.upstream = async req => (req.url.includes('/.well-known/oauth-protected-resource/') ? Response.json({ resource: ENDPOINT('std'), pad: 'x'.repeat(70_000) }) : base(req))
    expect(refusedWith(await start(w, id))).toBe('answer_too_large')
    expect(fx.log.entries.filter(e => e.host === HOSTS.login)).toEqual([])
  })

  it('a token too big for the record is refused answer_too_large and dropped, never a thrown write', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'bigtoken', signinDestinations('std'))
    const cb = await authorize(fx, started(await start(w, id)).authorizeUrl)
    const base = fx.fetch
    const BIG = `big-${'y'.repeat(50_000)}`
    let real = ''
    w.upstream = async req => {
      if (req.url.endsWith('/std/token')) {
        const body = (await (await base(req)).json()) as Record<string, unknown>
        real = body.access_token as string
        return Response.json({ ...body, access_token: BIG })
      }
      const auth = req.headers.get('Authorization')
      if (auth === `Bearer ${BIG}`) {
        const headers = new Headers(req.headers)
        headers.set('Authorization', `Bearer ${real}`)
        return base(new Request(req, { headers }))
      }
      return base(req)
    }
    expect(refusedWith(await complete(w, id, cb))).toBe('answer_too_large')
    expect(raw(w, id).token).toBeNull()
  })
})
