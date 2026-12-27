// Detect (connections/detect.ts) against the fixture addresses, in plain Node. Every claim about
// what was sent is read from the fixtures' own request log or from a spy on the sender, never from detect's own answer.
// Ways it can fail, written first (each turns a test here red):
//  1. a redirect followed, same origin or not (the log would hold the redirect's target);
//  2. a credential on a probe (an `Authorization`, a key header, or a credential kind other than `none` in the log);
//  3. a tool called, a client registered, a DELETE sent, anything past the request caps;
//  4. a private address allowed on a metadata hop (the trap host would be in the log);
//  5. a firewall page read as a sign-in question, or a redirect read as an open server;
//  6. a setting dropped from a step, or sent to a second endpoint on the same origin;
//  7. a reason that carries what a server said.
// Control for the "nothing happened" claims: the same log holds the lines detect is expected to send.
import { describe, expect, it, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { DETECT_ADDRESSES, DETECT_HOSTILE, DETECT_KEY_VARIANTS, DETECT_SIGNIN_VARIANTS } from '../../test/upstreams/mcp/detect'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import { KLAVIYO_LIKE, listAnswer, vendorCatalog } from './testing/catalog'
import type { DetectResult, HubResult } from '../index/contract'
import { fixtures, LEGACY, LOGIN, MODERN } from '../testing/fixtures/kit'
import { FIXTURE_MANIFESTS } from '../connectors/mcp/manifests/fixtures'
import { MANIFESTS } from '../connectors/mcp/manifests/index'
import { CATALOG, catalogEntry } from '../../shared/catalog'
import { fixtureResolver } from './testing/kit'
import { guardedSender } from './send'
import { bearerChallenge, boundResourceMetadata, DETECT_LIMITS, detectConnection, issuerDocumentAddresses, originLoginDocument, type DetectLimits } from './detect'
import { resourceCovers } from './destinations'
import { CONNECT_REASONS } from './reasons'
import { MCP_ADDRESS } from '../index/schemas'
import { MCP_LIST_MAX_VALUES } from '../oauth/http'
import type { MethodHookContext } from './hooks'

type Seen = { method: string; url: string; headers: Record<string, string>; body: string | null }

/** A sender over `upstream`, recording every request that really leaves (after the address checks). */
function rig(upstream: Upstream, connectors?: { find(id: string): null; forHost(host: string): { id: string } | null }) {
  const seen: Seen[] = []
  const recording: Upstream = async req => {
    const headers: Record<string, string> = {}
    req.headers.forEach((v, k) => {
      headers[k] = v
    })
    seen.push({ method: req.method, url: req.url, headers, body: req.method === 'GET' ? null : await req.clone().text() })
    return upstream(req)
  }
  const send = guardedSender({ destinations: () => null, upstream: async () => recording, resolvePublic: fixtureResolver, bound: false })
  const ctx = { deps: { send, ...(connectors ? { connectors } : {}) } } as unknown as MethodHookContext
  return { seen, ctx }
}

const detect = (ctx: MethodHookContext, url: string, limits?: DetectLimits) => detectConnection(ctx, { url }, { manifests: FIXTURE_MANIFESTS, ...(limits ? { limits } : {}) })
const value = (r: HubResult<DetectResult>): DetectResult => {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { ok: true; value: DetectResult }).value
}
const refusedWith = (r: HubResult<DetectResult>): string => {
  expect(r.ok).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}
const rpcOf = (s: Seen) => (s.body !== null && s.method === 'POST' ? (JSON.parse(s.body) as { method?: string }).method : undefined)
/** A request as one line: the RPC method of a POST, or `GET` and the path of a metadata read. */
const stepOf = (s: Seen) => rpcOf(s) ?? `GET ${new URL(s.url).pathname}`

describe('six addresses, six outcomes', () => {
  const expected = {
    open: { outcome: 'open', reason: null, era: 'modern', connector: null },
    signin: { outcome: 'signin', reason: null, era: null, connector: null },
    signin_needs_app: { outcome: 'signin_needs_app', reason: null, era: null, connector: null },
    key: { outcome: 'key', reason: null, era: null, connector: null },
    blocked: { outcome: 'blocked', reason: 'firewall_page', era: null, connector: null },
    not_mcp: { outcome: 'not_mcp', reason: 'not_mcp', era: null, connector: null },
  } as const

  for (const [name, url] of Object.entries(DETECT_ADDRESSES)) {
    it(`${name}: ${url}`, async () => {
      const fx = fixtures()
      const { ctx } = rig(fx.fetch)
      expect(value(await detect(ctx, url))).toMatchObject(expected[name as keyof typeof expected])
    })
  }

  // An address with no MCP server is named for the built connector whose hosts list it, and only then.
  it('not_mcp names the built connector that lists the host; nothing else ever does (the plants: other host, a port, another outcome, no catalog)', async () => {
    const fx = fixtures()
    const REST = DETECT_ADDRESSES.not_mcp
    const restHost = new URL(REST).hostname
    const catalog = { find: () => null, forHost: (h: string) => (h === restHost || h === new URL(MODERN).hostname ? { id: 'built-one' } : null) }
    // The control: the listed host is named.
    expect(value(await detect(rig(fx.fetch, catalog).ctx, REST))).toMatchObject({ outcome: 'not_mcp', connector: 'built-one' })
    // No catalog (the deployable build today): null.
    expect(value(await detect(rig(fx.fetch).ctx, REST))).toMatchObject({ outcome: 'not_mcp', connector: null })
    // A catalog that doesn't list the host: null.
    expect(value(await detect(rig(fx.fetch, { find: () => null, forHost: () => null }).ctx, REST))).toMatchObject({ outcome: 'not_mcp', connector: null })
    // A listed host that answers MCP is its own outcome and names nothing.
    expect(value(await detect(rig(fx.fetch, catalog).ctx, DETECT_ADDRESSES.open))).toMatchObject({ outcome: 'open', connector: null })
    // A port: a connector's requests take none, so none is named.
    // (The fixture serves the port-less host only, so the port is taken off on the wire.)
    const viaPlain: Upstream = req => fx.fetch(new Request(req.url.replace(':8443', ''), req))
    expect(value(await detect(rig(viaPlain, catalog).ctx, `https://${restHost}:8443/api/v1`))).toMatchObject({ outcome: 'not_mcp', connector: null })
  })
  it('a sign-in names its addresses by purpose, from the metadata it read: nothing else', async () => {
    const fx = fixtures()
    const { ctx } = rig(fx.fetch)
    const std = value(await detect(ctx, DETECT_ADDRESSES.signin))
    expect(std.destinations).toEqual({
      mcp: `${MODERN}/mcp`,
      metadata: [`${MODERN}/.well-known/oauth-protected-resource/mcp`, `${LOGIN}/.well-known/oauth-authorization-server/std`],
      issuer: `${LOGIN}/std`,
      authorize: `${LOGIN}/std/authorize`,
      token: `${LOGIN}/std/token`,
      registration: `${LOGIN}/std/register`,
      revoke: `${LOGIN}/std/revoke`,
    })
    const noreg = value(await detect(ctx, DETECT_ADDRESSES.signin_needs_app))
    expect(noreg.destinations).toMatchObject({ issuer: `${LOGIN}/noreg`, authorize: `${LOGIN}/noreg/authorize`, token: `${LOGIN}/noreg/token`, registration: null })
  })
  it('a registration-only login server is a sign-in too, and the OpenID document is read when the RFC 8414 one is absent', async () => {
    const fx = fixtures()
    const { ctx } = rig(fx.fetch)
    // `reg-only` and `oidc` are the login fixture's profiles; the resource is the same /as/<profile>/mcp on the modern host.
    for (const profile of ['reg-only', 'oidc', 'e10-redirect', 'e10-401']) {
      const r = value(await detect(ctx, `${MODERN}/as/${profile}/mcp`))
      expect(r.outcome, profile).toBe('signin')
      expect(r.destinations.issuer, profile).toBe(`${LOGIN}/${profile}`)
    }
  })
  it('the two key servers detect can\'t tell from the scheme are keys: a bare Bearer challenge, and no challenge', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    for (const url of Object.values(DETECT_KEY_VARIANTS)) expect(value(await detect(ctx, url)), url).toMatchObject({ outcome: 'key', reason: null })
    // Each looked for resource metadata at the two well-known addresses, then for a login server at its own origin, and
    // found none (control).
    expect(seen.filter(s => s.method === 'GET').map(s => s.url)).toEqual(['key-bearer', 'key-none'].flatMap(k => [`${MODERN}/.well-known/oauth-protected-resource/${k}/mcp`, `${MODERN}/.well-known/oauth-protected-resource`, `${MODERN}/.well-known/oauth-authorization-server`]))
  })
  it('a sign-in the challenge doesn\'t show is found from the metadata: no challenge at all, and a login server at the endpoint\'s own origin', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    const silent = value(await detect(ctx, DETECT_SIGNIN_VARIANTS.noChallenge))
    expect(silent).toMatchObject({ outcome: 'signin', destinations: { issuer: `${LOGIN}/std`, metadata: [`${MODERN}/.well-known/oauth-protected-resource/silent/mcp`, `${LOGIN}/.well-known/oauth-authorization-server/std`] } })
    seen.length = 0
    const ORIGIN = `https://${HOSTS.originLogin}`
    const origin = value(await detect(ctx, DETECT_SIGNIN_VARIANTS.originLogin))
    expect(origin).toEqual({
      outcome: 'signin', reason: null, era: null, connector: null,
      destinations: { mcp: `${ORIGIN}/mcp`, metadata: [`${ORIGIN}/.well-known/oauth-authorization-server`], issuer: ORIGIN, authorize: `${ORIGIN}/origin/authorize`, token: `${ORIGIN}/origin/token`, registration: `${ORIGIN}/origin/register`, revoke: `${ORIGIN}/origin/revoke` },
    })
    // The resource metadata was looked for first; only the origin's RFC 8414 document was read after it (no OpenID page).
    expect(seen.filter(s => s.method === 'GET').map(s => s.url)).toEqual([`${ORIGIN}/.well-known/oauth-protected-resource/mcp`, `${ORIGIN}/.well-known/oauth-protected-resource`, `${ORIGIN}/.well-known/oauth-authorization-server`])
    // The binding reads it back as "no resource metadata", and a binding with resource metadata as that address.
    expect(boundResourceMetadata(origin.destinations)).toBeNull()
    expect(boundResourceMetadata(silent.destinations)).toBe(`${MODERN}/.well-known/oauth-protected-resource/silent/mcp`)
    expect(originLoginDocument(`${ORIGIN}/a/mcp?x=1`)).toBe(`${ORIGIN}/.well-known/oauth-authorization-server`)
  })
  it('a challenge that names another scheme, or a 403, is a key server\'s: no metadata is read', async () => {
    for (const refusal of [new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'ApiKey realm="x"' } }), new Response(null, { status: 403 })]) {
      const { ctx, seen } = rig(async () => refusal.clone())
      expect(value(await detect(ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'key' })
      expect(seen.filter(s => s.method === 'GET')).toEqual([])
    }
  })
  it('a 2025-11-25 server is open, found by the fallback to initialize, on its own session', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    expect(value(await detect(ctx, DETECT_HOSTILE.legacyOpen.url))).toMatchObject({ outcome: 'open', era: 'legacy' })
    // The open list is followed by the resource-metadata reads that would say it signs in for calls: none answers here.
    expect(seen.map(stepOf)).toEqual(['server/discover', 'initialize', 'tools/list', 'GET /.well-known/oauth-protected-resource/mcp', 'GET /.well-known/oauth-protected-resource'])
    expect(seen[2]!.headers['mcp-session-id']).toMatch(/^legacy-session-/)
    // The streamed variety answers the same way.
    const sse = rig(fx.fetch)
    expect(value(await detect(sse.ctx, `${LEGACY}/sse/mcp`))).toMatchObject({ outcome: 'open', era: 'legacy' })
  })
})

describe('what it never does', () => {
  const addresses = [...Object.values(DETECT_ADDRESSES), ...Object.values(DETECT_KEY_VARIANTS), ...Object.values(DETECT_SIGNIN_VARIANTS), ...Object.values(DETECT_HOSTILE).map(h => h.url), `${MODERN}/as/e10-redirect/mcp`, `${LEGACY}/mcp`]
  it('sends no credential, registers no client, calls no tool, deletes no session, and stays under its caps', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    for (const url of addresses) {
      fx.log.clear()
      seen.length = 0
      await detect(ctx, url)
      const posts = seen.filter(s => s.method === 'POST')
      const gets = seen.filter(s => s.method === 'GET')
      expect(posts.length, `${url} POSTs`).toBeLessThanOrEqual(DETECT_LIMITS.posts)
      expect(gets.length, `${url} GETs`).toBeLessThanOrEqual(DETECT_LIMITS.gets)
      // The only redirect followed is a same-origin move of the pasted address: nothing named on another host was asked.
      for (const e of fx.log.entries) {
        if (e.location === undefined) continue
        const to = new URL(e.location, `https://${e.host}`)
        if (to.host !== e.host) expect(fx.log.entries.filter(n => n.seq > e.seq && n.host === to.host && n.path === to.pathname), url).toEqual([])
      }
      expect(seen.filter(s => s.method !== 'GET' && s.method !== 'POST'), url).toEqual([])
      for (const s of seen) {
        expect(Object.keys(s.headers).filter(h => ['authorization', 'x-api-key', 'cookie', 'proxy-authorization'].includes(h)), url).toEqual([])
      }
      expect(fx.log.entries.map(e => e.credential), url).toEqual(fx.log.entries.map(() => 'none'))
      expect(fx.log.entries.filter(e => e.rpc === 'tools/call' || e.tool !== undefined), url).toEqual([])
      expect(fx.log.entries.filter(e => e.path.endsWith('/register') || e.path.endsWith('/token') || e.path.endsWith('/authorize')), url).toEqual([])
      expect(fx.as.registrations.length, url).toBe(0)
      expect(fx.as.tokenRequests.length, url).toBe(0)
      // Control: detect did send, and what the log holds is what it is expected to send (the pasted address first).
      expect(fx.log.entries.length, `${url} sent something`).toBeGreaterThan(0)
      expect(fx.log.entries[0]!.rpc, url).toBeDefined()
    }
  })
  it('every request that left was a probe, a list or a metadata read (control: the expected lines are all there for a sign-in)', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    await detect(ctx, DETECT_ADDRESSES.signin)
    expect(seen.map(s => `${s.method} ${s.method === 'POST' ? rpcOf(s) : new URL(s.url).pathname}`)).toEqual([
      'POST server/discover',
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /.well-known/oauth-authorization-server/std',
    ])
    // A modern probe carries the headers the transport page requires, so a server isn't turned away for our mistake.
    expect(seen[0]!.headers).toMatchObject({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' })
  })
})

describe('a web page, a challenge page or a redirect answered, not the tool', () => {
  it('the firewall page is `blocked`, whatever its status, and its text is not carried', async () => {
    const fx = fixtures()
    const { ctx } = rig(fx.fetch)
    const r = value(await detect(ctx, DETECT_ADDRESSES.blocked))
    expect(r).toEqual({ outcome: 'blocked', reason: 'firewall_page', era: null, connector: null, destinations: { mcp: `https://${HOSTS.blocked}/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null } })
    expect(JSON.stringify(r)).not.toContain('UPSTREAM TEXT')
    // Not a sign-in question: it didn't go on to read metadata, and it asked once (a page isn't a reason to probe again).
    expect(fx.log.entries).toHaveLength(1)
  })
  it('a 200 HTML page (a web page, not a challenge) is `blocked` too', async () => {
    const { ctx } = rig(async () => new Response('<!doctype html><html><body>Welcome</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
    expect(value(await detect(ctx, 'https://site.example.com/mcp'))).toMatchObject({ outcome: 'blocked', reason: 'firewall_page' })
  })

  for (const [name, h] of [['another origin', DETECT_HOSTILE.redirectCrossOrigin]] as const) {
    it(`an address that redirects (${name}) is \`blocked\` and the redirect is never followed`, async () => {
      const fx = fixtures()
      const { ctx, seen } = rig(fx.fetch)
      expect(value(await detect(ctx, h.url))).toMatchObject({ outcome: 'blocked', reason: 'redirected', era: null })
      // Control: the redirecting address was asked, once. The log holds nothing at the open server it points to.
      expect(seen).toHaveLength(1)
      expect(fx.log.entries.map(e => `${e.host}${e.path} ${e.status}`)).toEqual([`${new URL(h.url).host}${new URL(h.url).pathname} 307`])
      expect(fx.log.entries.filter(e => e.path === '/open/mcp')).toEqual([])
    })
  }
  it('a 307 or 308 to the same origin is followed once, and detect answers the new address for the Admin to confirm', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    expect(value(await detect(ctx, DETECT_HOSTILE.redirectSameOrigin.url))).toMatchObject({ outcome: 'open', era: 'modern', destinations: { mcp: `${MODERN}/open/mcp` } })
    expect(seen.map(s => `${stepOf(s)} ${new URL(s.url).pathname}`)).toEqual(['server/discover /moved/mcp', 'server/discover /open/mcp', 'tools/list /open/mcp', 'GET /.well-known/oauth-protected-resource/open/mcp /.well-known/oauth-protected-resource/open/mcp', 'GET /.well-known/oauth-protected-resource /.well-known/oauth-protected-resource'])
    // A second move, a 302, a move to another scheme or port, or a move a reviewed address's probe got is never followed.
    const moving = (status: number, to: (u: URL) => string): Upstream => async req => new Response(null, { status, headers: { Location: to(new URL(req.url)) } })
    for (const [status, to] of [[308, (u: URL) => `${u.pathname}x`], [302, () => '/other/mcp'], [307, () => 'https://site.example.com:8443/mcp'], [308, () => 'http://site.example.com/mcp']] as const) {
      const r = rig(moving(status, to))
      expect(value(await detect(r.ctx, 'https://site.example.com/mcp')), `${status}`).toMatchObject({ outcome: 'blocked', reason: 'redirected' })
      expect(r.seen.length, `${status}`).toBeLessThanOrEqual(2)
    }
    // A reviewed address, with a setting or none (every catalog manifest has none), is never moved.
    for (const settings of [{ plain_tools: 'mode=tools' }, {}] as Record<string, string>[]) {
      const known = rig(fx.fetch)
      const manifests = [{ endpoint: DETECT_HOSTILE.redirectSameOrigin.url, settings, tools: {} }]
      expect(value(await detectConnection(known.ctx, { url: DETECT_HOSTILE.redirectSameOrigin.url }, { manifests })), JSON.stringify(settings)).toMatchObject({ outcome: 'blocked', reason: 'redirected' })
      expect(known.seen).toHaveLength(1)
    }
  })
  it('a redirect on a metadata address is "not here", never followed, and the next address is tried (E10)', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    const r = value(await detect(ctx, `${MODERN}/as/e10-redirect/mcp`))
    expect(r.outcome).toBe('signin')
    const redirected = fx.log.entries.find(e => e.location !== undefined)!
    expect(redirected.path).toBe('/.well-known/oauth-authorization-server/e10-redirect')
    // The redirect's target (`std`'s document) was never asked.
    expect(seen.map(s => s.url)).not.toContain(`${LOGIN}/.well-known/oauth-authorization-server/std`)
  })
})

describe('an address a server names is a hop like any other', () => {
  it('a metadata address at a private address is refused and never sent', async () => {
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    expect(refusedWith(await detect(ctx, DETECT_HOSTILE.privateMetadata.url))).toBe('metadata_address_refused')
    // Control: the resource's own metadata was read (that is where the private address came from).
    expect(fx.log.entries.map(e => `${e.method} ${e.host}${e.path}`)).toEqual([
      `POST ${HOSTS.modern}/private-meta/mcp`,
      `GET ${HOSTS.modern}/.well-known/oauth-protected-resource/private-meta/mcp`,
    ])
    expect(fx.log.entries.filter(e => e.host === HOSTS.privateTrap)).toEqual([])
    expect(seen.map(s => new URL(s.url).host)).not.toContain(HOSTS.privateTrap)
  })

  const hostile: [string, (host: string) => Record<string, unknown>][] = [
    ['an http issuer', () => ({ authorization_servers: ['http://login.example.com/'] })],
    ['a loopback issuer', () => ({ authorization_servers: ['https://127.0.0.1/'] })],
    ['a link-local issuer', () => ({ authorization_servers: ['https://169.254.169.254/'] })],
    ['an issuer name with no dot', () => ({ authorization_servers: ['https://intranet/'] })],
  ]
  for (const [name, doc] of hostile) {
    it(`${name} in the resource metadata is refused before any request to it`, async () => {
      const fx = fixtures()
      const upstream: Upstream = async req => {
        const u = new URL(req.url)
        if (req.method === 'POST') return new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="https://res.example.com/.well-known/oauth-protected-resource/mcp"` } })
        if (u.host === 'res.example.com') return Response.json({ resource: 'https://res.example.com/mcp', ...doc(u.host) })
        return fx.fetch(req)
      }
      const { ctx, seen } = rig(upstream)
      expect(refusedWith(await detect(ctx, 'https://res.example.com/mcp'))).toBe('metadata_address_refused')
      expect(seen.map(s => new URL(s.url).host)).toEqual(['res.example.com', 'res.example.com'])
    })
  }
  it('a challenge naming a private resource-metadata address is refused and never sent', async () => {
    const upstream: Upstream = async () => new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="https://10.0.0.7/prm"' } })
    const { ctx, seen } = rig(upstream)
    expect(refusedWith(await detect(ctx, 'https://res.example.com/mcp'))).toBe('metadata_address_refused')
    expect(seen).toHaveLength(1)
  })
  it('a pasted address that is private, or that resolves to one, is refused as the person\'s own address', async () => {
    const { ctx, seen } = rig(async () => new Response('no'))
    expect(refusedWith(await detect(ctx, 'https://10.0.0.7/mcp'))).toBe('address_not_public')
    expect(refusedWith(await detect(ctx, 'https://localhost/mcp'))).toBe('address_not_public')
    expect(seen).toEqual([])
    const refusing = guardedSender({ destinations: () => null, upstream: async () => async () => new Response('no'), resolvePublic: async () => false, bound: false })
    expect(refusedWith(await detectConnection({ deps: { send: refusing } } as unknown as MethodHookContext, { url: 'https://far.example.com/mcp' }))).toBe('address_unresolved')
  })
})

describe('what a server\'s metadata may say', () => {
  const rmDefault = 'https://res.example.com/.well-known/oauth-protected-resource/mcp'
  const challenge = new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${rmDefault}"` } })
  const world = (prm: unknown, as?: unknown, rm: string = rmDefault): Upstream => async req => {
    if (req.method === 'POST') return rm === rmDefault ? challenge.clone() : new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${rm}"` } })
    const u = new URL(req.url)
    if (u.host === 'res.example.com') return typeof prm === 'string' ? new Response(prm, { headers: { 'Content-Type': 'application/json' } }) : Response.json(prm)
    if (as !== undefined) return typeof as === 'string' ? new Response(as, { headers: { 'Content-Type': 'application/json' } }) : Response.json(as)
    return new Response(null, { status: 404 })
  }
  const prm = (over: Record<string, unknown> = {}) => ({ resource: 'https://res.example.com/mcp', authorization_servers: ['https://login.example.com'], ...over })
  const doc = (over: Record<string, unknown> = {}) => ({ issuer: 'https://login.example.com', authorization_endpoint: 'https://login.example.com/authorize', token_endpoint: 'https://login.example.com/token', client_id_metadata_document_supported: true, code_challenge_methods_supported: ['S256'], ...over })
  it('a resource that names another resource is not trusted; one that names the endpoint\'s origin or a path prefix of it is', async () => {
    for (const other of ['https://other.example.com/mcp', 'https://res.example.com/x', 'https://res.example.com/m', 'https://res.example.com/mcp/sub', 'https://res.example.com/?a=1']) {
      expect(refusedWith(await detect(rig(world(prm({ resource: other }), doc())).ctx, 'https://res.example.com/mcp')), other).toBe('metadata_mismatch')
    }
    for (const covering of ['https://res.example.com', 'https://res.example.com/', 'https://res.example.com/mcp']) {
      expect(value(await detect(rig(world(prm({ resource: covering }), doc())).ctx, 'https://res.example.com/mcp')), covering).toMatchObject({ outcome: 'signin' })
    }
    // The rule itself (the MCP SDK's): same origin, a whole-segment prefix, no query on the resource.
    expect(resourceCovers('https://h.example.com', 'https://h.example.com/a/mcp?x=1')).toBe(true)
    expect(resourceCovers('https://h.example.com/a', 'https://h.example.com/a/mcp')).toBe(true)
    expect(resourceCovers('https://h.example.com/a', 'https://h.example.com/ab/mcp')).toBe(false)
    expect(resourceCovers('https://h.example.com:8443/', 'https://h.example.com/mcp')).toBe(false)
    expect(resourceCovers('not a url', 'https://h.example.com/mcp')).toBe(false)
  })
  it('another issuer\'s document is never taken (the issuer must equal the one asked for, as a plain string)', async () => {
    expect(refusedWith(await detect(rig(world(prm(), doc({ issuer: 'https://login.example.com/' }))).ctx, 'https://res.example.com/mcp'))).toBe('metadata_mismatch')
    // As the MCP SDK's echo check: a named issuer ending in `/` takes its document's issuer without it (Google's
    // `https://accounts.google.com/` and `https://accounts.google.com`), never the other way round (above).
    expect(value(await detect(rig(world(prm({ authorization_servers: ['https://login.example.com/'] }), doc())).ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'signin', destinations: { authorize: 'https://login.example.com/authorize' } })
    // Only with no path: the sign-in holds a path exactly, so detect never takes what it would refuse.
    expect(refusedWith(await detect(rig(world(prm({ authorization_servers: ['https://login.example.com/t/'] }), doc({ issuer: 'https://login.example.com/t' }))).ctx, 'https://res.example.com/mcp'))).toBe('metadata_mismatch')
    expect(refusedWith(await detect(rig(world(prm(), doc({ issuer: 'https://evil.example.com' }))).ctx, 'https://res.example.com/mcp'))).toBe('metadata_mismatch')
    expect(value(await detect(rig(world(prm(), doc())).ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'signin' })
  })
  it('a known vendor\'s sign-in page is taken only with that vendor\'s own token address and issuer', async () => {
    const page = 'https://mcp.notion.com/authorize'
    // No resource metadata: the endpoint's own origin is its login server, and names itself.
    const own = { issuer: 'https://res.example.com', authorization_endpoint: page, token_endpoint: 'https://res.example.com/token', registration_endpoint: 'https://res.example.com/register', code_challenge_methods_supported: ['S256'] }
    const origin = (body: unknown): Upstream => async req => (req.method === 'POST' ? new Response(null, { status: 401 }) : new URL(req.url).pathname === '/.well-known/oauth-authorization-server' ? Response.json(body) : new Response(null, { status: 404 }))
    expect(refusedWith(await detect(rig(origin(own)).ctx, 'https://res.example.com/mcp'))).toBe('metadata_mismatch')
    // The control: the same document with its own sign-in page.
    expect(value(await detect(rig(origin({ ...own, authorization_endpoint: 'https://res.example.com/authorize' })).ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'signin' })
    // With resource metadata too; and a vendor nobody has reviewed may split its hosts.
    expect(refusedWith(await detect(rig(world(prm(), doc({ authorization_endpoint: page }))).ctx, 'https://res.example.com/mcp'))).toBe('metadata_mismatch')
    expect(value(await detect(rig(world(prm(), doc({ token_endpoint: 'https://tokens.example.net/token' }))).ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'signin' })
  })
  it('a vendor\'s sign-in page is taken only for a tool on that vendor\'s hosts; an account many tools take, for any', async () => {
    const at = (issuer: string, page: string, token: string) => detect(rig(world(prm({ authorization_servers: [issuer] }), doc({ issuer, authorization_endpoint: page, token_endpoint: token }))).ctx, 'https://res.example.com/mcp')
    expect(refusedWith(await at('https://mcp.notion.com', 'https://mcp.notion.com/authorize', 'https://mcp.notion.com/token'))).toBe('metadata_mismatch')
    expect(value(await at('https://accounts.google.com', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token'))).toMatchObject({ outcome: 'signin' })
  })
  it('PKCE S256 must be listed: plain alone, or no list, is refused; plain beside S256 (Canva) is a sign-in', async () => {
    const run = (over: Record<string, unknown>) => detect(rig(world(prm(), doc(over))).ctx, 'https://res.example.com/mcp')
    expect(refusedWith(await run({ code_challenge_methods_supported: ['plain'] }))).toBe('metadata_unreadable')
    expect(refusedWith(await run({ code_challenge_methods_supported: undefined }))).toBe('metadata_unreadable')
    expect(refusedWith(await run({ code_challenge_methods_supported: 'S256' }))).toBe('metadata_unreadable')
    expect(value(await run({ code_challenge_methods_supported: ['plain', 'S256'] }))).toMatchObject({ outcome: 'signin' })
  })
  it('endpoints that are private, not https, carry a query, or are missing are refused with one reason each', async () => {
    const run = async (over: Record<string, unknown>) => refusedWith(await detect(rig(world(prm(), doc(over))).ctx, 'https://res.example.com/mcp'))
    expect(await run({ token_endpoint: 'https://10.0.0.7/token' })).toBe('metadata_address_refused')
    expect(await run({ authorization_endpoint: 'http://login.example.com/authorize' })).toBe('metadata_address_refused')
    expect(await run({ authorization_endpoint: 'https://login.example.com/authorize?x=1' })).toBe('metadata_unreadable')
    expect(await run({ token_endpoint: undefined })).toBe('metadata_unreadable')
    expect(await run({ registration_endpoint: 'https://127.0.0.1/register' })).toBe('metadata_address_refused')
  })
  it('metadata that isn\'t a JSON object is unreadable; absent metadata is a key server', async () => {
    expect(refusedWith(await detect(rig(world('[1]')).ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
    expect(refusedWith(await detect(rig(world(prm({ authorization_servers: [] }))).ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
    const none: Upstream = async req => (req.method === 'POST' ? challenge.clone() : new Response(null, { status: 404 }))
    expect(value(await detect(rig(none).ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'key' })
  })
  it('an address past 2048 characters is unreadable and never sent: the challenge\'s, an endpoint\'s, and an issuer\'s discovery address', async () => {
    const long = (n: number) => 'a'.repeat(n)
    // The challenge names a resource-metadata address of 2100 characters.
    const huge: Upstream = async () => new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="https://res.example.com/${long(2100)}"` } })
    const a = rig(huge)
    expect(refusedWith(await detect(a.ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
    expect(a.seen).toHaveLength(1)
    // An endpoint of 2100 characters in the login server's document.
    const b = rig(world(prm(), doc({ token_endpoint: `https://login.example.com/${long(2100)}` })))
    expect(refusedWith(await detect(b.ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
    // An issuer that fits (2038) whose discovery addresses don't (2077).
    const issuer = `https://login.example.com/${long(2012)}`
    expect(issuer.length).toBeLessThanOrEqual(2048)
    const c = rig(world(prm({ authorization_servers: [issuer] })))
    expect(refusedWith(await detect(c.ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
    expect(c.seen.filter(s => new URL(s.url).host === 'login.example.com')).toEqual([])
  })
  it('a resource-metadata address may carry a non-secret query; a secret query there or any query elsewhere is refused', async () => {
    const meta = `${rmDefault}?tenant=acme`
    const found = rig(world(prm(), doc(), meta))
    expect(value(await detect(found.ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'signin', destinations: { metadata: [meta, 'https://login.example.com/.well-known/oauth-authorization-server'] } })
    expect(found.seen.filter(s => s.method === 'GET').map(s => s.url)).toContain(meta)
    const secret = rig(world(prm(), doc(), 'https://res.example.com/prm?token=abc'))
    expect(refusedWith(await detect(secret.ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
    expect(secret.seen.filter(s => s.method === 'GET')).toEqual([])
    // The query is allowed only on a metadata address: an issuer with one is still refused.
    expect(refusedWith(await detect(rig(world(prm({ authorization_servers: ['https://login.example.com/?tenant=acme'] }), doc())).ctx, 'https://res.example.com/mcp'))).toBe('metadata_unreadable')
  })
  it('reads the challenge and the discovery order as the specs say', () => {
    expect(bearerChallenge('Bearer realm="x", resource_metadata="https://a.example.com/prm"')).toEqual({ bearer: true, resourceMetadata: 'https://a.example.com/prm' })
    expect(bearerChallenge('ApiKey realm="x", header="X-Api-Key"')).toEqual({ bearer: false, resourceMetadata: null })
    expect(bearerChallenge('ApiKey realm="x", Bearer resource_metadata=https://a.example.com/prm')).toEqual({ bearer: true, resourceMetadata: 'https://a.example.com/prm' })
    expect(bearerChallenge('Bearer')).toEqual({ bearer: true, resourceMetadata: null })
    expect(bearerChallenge(null)).toEqual({ bearer: false, resourceMetadata: null })
    expect(issuerDocumentAddresses(new URL('https://l.example.com'))).toEqual(['https://l.example.com/.well-known/oauth-authorization-server', 'https://l.example.com/.well-known/openid-configuration'])
    expect(issuerDocumentAddresses(new URL('https://l.example.com/t/v2.0'))).toEqual(['https://l.example.com/.well-known/oauth-authorization-server/t/v2.0', 'https://l.example.com/.well-known/openid-configuration/t/v2.0', 'https://l.example.com/t/v2.0/.well-known/openid-configuration'])
  })
})

describe('the request and byte caps hold', () => {
  it('4 POSTs at most, whatever answers: a server that answers every POST with something odd costs 2', async () => {
    for (const odd of [() => new Response('{"hello":1}', { status: 404, headers: { 'Content-Type': 'application/json' } }), () => new Response('nope', { status: 400 }), () => new Response(null, { status: 405 })]) {
      const { ctx, seen } = rig(async () => odd())
      expect(value(await detect(ctx, 'https://site.example.com/mcp'))).toMatchObject({ outcome: 'not_mcp', reason: 'not_mcp' })
      expect(seen.filter(s => s.method === 'POST').map(rpcOf)).toEqual(['server/discover', 'initialize'])
    }
  })
  it('6 metadata GETs at most, when every address answers a document or nothing', async () => {
    const seenUrls: string[] = []
    const upstream: Upstream = async req => {
      seenUrls.push(`${req.method} ${req.url}`)
      if (req.method === 'POST') return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
      return new Response(null, { status: 404 })
    }
    expect(value(await detect(rig(upstream).ctx, 'https://res.example.com/a/b/mcp')).outcome).toBe('key')
    // Two resource-metadata addresses, then the origin's login-server document: 3.
    expect(seenUrls.filter(u => u.startsWith('GET')).length).toBe(3)
    // A resource that is found leaves the login server's three addresses, all absent: 4 in all.
    const gets: string[] = []
    const deep: Upstream = async req => {
      if (req.method === 'POST') return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="https://res.example.com/prm"' } })
      gets.push(req.url)
      if (req.url === 'https://res.example.com/prm') return Response.json({ resource: 'https://res.example.com/mcp', authorization_servers: ['https://login.example.com/t/v2.0'] })
      return new Response(null, { status: 404 })
    }
    expect(value(await detect(rig(deep).ctx, 'https://res.example.com/mcp')).outcome).toBe('key')
    expect(gets).toHaveLength(4)
    // The longest path: no pointer in the challenge, the resource metadata at the second well-known address, and a path
    // issuer whose document is at its third discovery address (5 GETs): a sign-in.
    const longest: string[] = []
    const issuer = 'https://login.example.com/t/v2.0'
    const far: Upstream = async req => {
      if (req.method === 'POST') return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="x"' } })
      longest.push(req.url)
      if (req.url === 'https://res.example.com/.well-known/oauth-protected-resource') return Response.json({ resource: 'https://res.example.com', authorization_servers: [issuer] })
      if (req.url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t`, registration_endpoint: `${issuer}/r`, code_challenge_methods_supported: ['S256'] })
      return new Response(null, { status: 404 })
    }
    expect(value(await detect(rig(far).ctx, 'https://res.example.com/mcp'))).toMatchObject({ outcome: 'signin', destinations: { issuer } })
    expect(longest).toHaveLength(5)
  })
  it('an open server\'s list as big as a call\'s answer (1 MiB) is read whole: open', async () => {
    const tools = Array.from({ length: 2000 }, (_, i) => ({ name: `tool_${i}`, description: 'd'.repeat(480), inputSchema: { type: 'object' } }))
    const big: Upstream = async req => {
      if (req.method === 'GET') return new Response(null, { status: 404 })
      const body = JSON.parse(await req.text()) as { id: number; method: string }
      const result = body.method === 'tools/list' ? { tools } : { capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } }
      return Response.json({ jsonrpc: '2.0', id: body.id, result })
    }
    const listed = JSON.stringify({ tools }).length
    expect(listed).toBeGreaterThan(1024 * 1024)
    expect(listed).toBeLessThan(DETECT_LIMITS.probeBytes)
    expect(value(await detect(rig(big).ctx, 'https://site.example.com/mcp'))).toMatchObject({ outcome: 'open', era: 'modern' })
  })

  it('an open server\'s whole catalog past 4 MiB in one list page is read whole: open', async () => {
    const catalog = vendorCatalog(KLAVIYO_LIKE)
    const big: Upstream = async req => {
      if (req.method === 'GET') return new Response(null, { status: 404 })
      const body = JSON.parse(await req.text()) as { id: number; method: string }
      if (body.method === 'tools/list') return new Response(listAnswer(body.id, catalog), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } } })
    }
    expect(listAnswer(1, catalog).length).toBeGreaterThan(DETECT_LIMITS.probeBytes)
    expect(value(await detect(rig(big).ctx, 'https://site.example.com/mcp'))).toMatchObject({ outcome: 'open', era: 'modern' })
  })

  it.each(['application/json', 'text/event-stream'])('a list past the value cap is refused before parsing (%s)', async type => {
    // 1,000,000 empty objects plus the envelope's own values: past MCP_LIST_MAX_VALUES, well under the 8 MiB page cap.
    const body = `{"jsonrpc":"2.0","id":2,"result":{"tools":[${'{},'.repeat(MCP_LIST_MAX_VALUES).slice(0, -1)}]}}`
    const capped: Upstream = async req => {
      if (req.method === 'GET') return new Response(null, { status: 404 })
      const ask = JSON.parse(await req.text()) as { id: number; method: string }
      if (ask.method !== 'tools/list') return Response.json({ jsonrpc: '2.0', id: ask.id, result: { capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } } })
      return new Response(type === 'application/json' ? body : `event: message\ndata: ${body}\n\n`, { status: 200, headers: { 'Content-Type': type } })
    }
    expect(refusedWith(await detect(rig(capped).ctx, 'https://site.example.com/mcp'))).toBe('answer_too_large')
  })

  it('a request past the limits throws before it is sent (the guard itself)', async () => {
    const { ctx, seen } = rig(fixtures().fetch)
    const tight: DetectLimits = { ...DETECT_LIMITS, posts: 1 }
    // discover (1) then tools/list (2) would be the second POST: the run ends `internal`, and the second was never sent.
    const r = await detect(ctx, DETECT_ADDRESSES.open, tight)
    expect(r).toEqual({ ok: false, error: { code: 'internal', message: 'internal error' } })
    expect(seen).toHaveLength(1)
  })

  it('an answer past the byte cap is refused, and the body is not read past it', async () => {
    let pulled = 0
    const chunk = new Uint8Array(1024).fill(97)
    const big: Upstream = async () => new Response(new ReadableStream({ pull(c) { pulled += chunk.byteLength; c.enqueue(chunk) } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const small: DetectLimits = { ...DETECT_LIMITS, probeBytes: 4096 }
    expect(refusedWith(await detect(rig(big).ctx, 'https://site.example.com/mcp', small))).toBe('answer_too_large')
    expect(pulled).toBeLessThanOrEqual(4096 + 4 * 1024)
    // The same for a metadata document.
    pulled = 0
    const meta: Upstream = async req => (req.method === 'POST' ? new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } }) : big(req))
    expect(refusedWith(await detect(rig(meta).ctx, 'https://site.example.com/mcp', { ...DETECT_LIMITS, metadataBytes: 4096 }))).toBe('answer_too_large')
    expect(pulled).toBeLessThanOrEqual(4096 + 4 * 1024)
  })

  it('a stream that stays open after its answer is read to the answer only', async () => {
    const fx = fixtures()
    const { ctx } = rig(fx.fetch)
    expect(value(await detect(ctx, `${MODERN}/stream-open/mcp`))).toMatchObject({ outcome: 'open', era: 'modern' })
    expect(fx.modern.streamsCancelled).toBe(2)
  })

  it('a server that never answers is `timed_out`, and one that drops the connection is `unreachable`', async () => {
    const hang: Upstream = req => new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const quick: DetectLimits = { ...DETECT_LIMITS, requestMs: 30 }
    expect(refusedWith(await detect(rig(hang).ctx, 'https://site.example.com/mcp', quick))).toBe('timed_out')
    const stall: Upstream = async req => new Response(new ReadableStream({ start(c) { req.signal.addEventListener('abort', () => c.error(new Error('x'))) } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    expect(refusedWith(await detect(rig(stall).ctx, 'https://site.example.com/mcp', quick))).toBe('timed_out')
    const dropped: Upstream = async () => {
      throw new TypeError('network down')
    }
    expect(refusedWith(await detect(rig(dropped).ctx, 'https://site.example.com/mcp'))).toBe('unreachable')
    expect(refusedWith(await detect(rig(async () => new Response('x', { status: 503 })).ctx, 'https://site.example.com/mcp'))).toBe('unreachable')
    expect(refusedWith(await detect(rig(async () => new Response('x', { status: 429 })).ctx, 'https://site.example.com/mcp'))).toBe('rate_limited')
  })

  it('a whole run has a deadline too', async () => {
    const { ctx } = rig(fixtures().fetch)
    expect(refusedWith(await detect(ctx, DETECT_ADDRESSES.open, { ...DETECT_LIMITS, totalMs: 0 }))).toBe('timed_out')
  })
})

describe('known-server settings hold on every step', () => {
  const pathOf = (u: string) => new URL(u).pathname
  const queryOf = (u: string) => new URL(u).search

  it('the code-mode fixture is asked for plain tools on both POSTs, and a second endpoint on its origin is not', async () => {
    expect(FIXTURE_MANIFESTS.map(m => m.endpoint)).toContain(`${MODERN}/codemode/mcp`)
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    expect(value(await detect(ctx, `${MODERN}/codemode/mcp`)).outcome).toBe('open')
    const mine = seen.filter(s => pathOf(s.url) === '/codemode/mcp')
    expect(mine.map(rpcOf)).toEqual(['server/discover', 'tools/list'])
    expect(mine.map(s => queryOf(s.url))).toEqual(['?mode=tools', '?mode=tools'])
    // The second endpoint on the same origin has no manifest: no query, on any step.
    seen.length = 0
    expect(value(await detect(ctx, `${MODERN}/codemode-other/mcp`)).outcome).toBe('open')
    const posts = seen.filter(s => s.method === 'POST')
    expect(posts.map(s => pathOf(s.url))).toEqual(['/codemode-other/mcp', '/codemode-other/mcp'])
    expect(posts.map(s => queryOf(s.url))).toEqual(['', ''])
  })

  it('a legacy server\'s three steps carry it too, and the destination returned has no query', async () => {
    const manifests = [{ endpoint: `${LEGACY}/mcp`, settings: { plain_tools: 'mode=tools' }, tools: {} }]
    const fx = fixtures()
    const { ctx, seen } = rig(fx.fetch)
    const r = value(await detectConnection(ctx, { url: `${LEGACY}/mcp` }, { manifests }))
    expect(r.destinations.mcp).toBe(`${LEGACY}/mcp`)
    expect(seen.filter(s => s.method === 'POST').map(s => queryOf(s.url))).toEqual(['?mode=tools', '?mode=tools', '?mode=tools'])
  })

  it('a setting that isn\'t one name=value pair is `settings_invalid`, and nothing is sent', async () => {
    for (const bad of ['yes', 'mode=tools&x=1', 'mode=', '=tools', 'Mode=Tools ', 'a=b=c']) {
      const { ctx, seen } = rig(fixtures().fetch)
      const r = await detectConnection(ctx, { url: `${MODERN}/open/mcp` }, { manifests: [{ endpoint: `${MODERN}/open/mcp`, settings: { plain_tools: bad }, tools: {} }] })
      expect(refusedWith(r), bad).toBe('settings_invalid')
      expect(seen, bad).toEqual([])
    }
  })
})

describe('what it logs', () => {
  const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(c => String(c[0]))

  it('a bug or an unexpected failure is one fixed-code line with nothing a server said; refusals log nothing', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      // A budget past its limit is a bug.
      await detect(rig(fixtures().fetch).ctx, DETECT_ADDRESSES.open, { ...DETECT_LIMITS, posts: 1 })
      expect(lines(spy)).toEqual(['{"event":"hub_internal","code":"detect_bug"}'])
      spy.mockClear()
      // The network failing is one line, and what it said is nowhere in it.
      const dropped: Upstream = async () => {
        throw new TypeError('SECRET_TEXT network down')
      }
      expect(refusedWith(await detect(rig(dropped).ctx, 'https://site.example.com/mcp'))).toBe('unreachable')
      expect(lines(spy)).toEqual(['{"event":"hub_internal","code":"detect_hop_failed"}'])
      spy.mockClear()
      // Control: refusals a server causes (a firewall page, a redirect, a timeout, a private metadata address) log nothing.
      const fx = fixtures()
      const { ctx } = rig(fx.fetch)
      for (const url of [DETECT_ADDRESSES.blocked, DETECT_HOSTILE.redirectCrossOrigin.url, DETECT_HOSTILE.privateMetadata.url, DETECT_ADDRESSES.not_mcp]) await detect(ctx, url)
      const hang: Upstream = req => new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(new Error('aborted'))))
      await detect(rig(hang).ctx, 'https://site.example.com/mcp', { ...DETECT_LIMITS, requestMs: 20 })
      expect(lines(spy)).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('a reason carries no request or response text', () => {
  const CANARY = 'CANARY_SECRET_9f31'
  const arbText = fc.string({ maxLength: 40 }).map(s => `${CANARY}${s}`)
  const arbBody = fc.oneof(
    arbText,
    arbText.map(t => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: t } })),
    arbText.map(t => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [], note: t } })),
    arbText.map(t => JSON.stringify({ resource: 'https://res.example.com/mcp', authorization_servers: ['https://login.example.com'], note: t })),
    arbText.map(t => JSON.stringify({ issuer: 'https://login.example.com', authorization_endpoint: 'https://login.example.com/a', token_endpoint: 'https://login.example.com/t', note: t })),
    arbText.map(t => `<html><body>${t}</body></html>`),
  )
  const arbAnswer = fc.record({
    status: fc.constantFrom(200, 202, 204, 301, 307, 400, 401, 403, 404, 405, 415, 429, 500, 503),
    type: fc.constantFrom('application/json', 'text/html', 'text/plain', 'text/event-stream', ''),
    challenge: fc.option(fc.constantFrom(`Bearer error="${CANARY}"`, `Bearer resource_metadata="https://res.example.com/prm", error_description="${CANARY}"`, `ApiKey realm="${CANARY}"`, CANARY), { nil: undefined }),
    cf: fc.boolean(),
    location: arbText,
    body: arbBody,
  })

  test.prop([fc.array(arbAnswer, { minLength: 1, maxLength: 6 }), fc.constantFrom('https://res.example.com/mcp', 'https://res.example.com/a/mcp')], { numRuns: 300 })(
    'whatever a server says, the answer holds listed codes and addresses, never what it said',
    async (answers, url) => {
      let n = 0
      const upstream: Upstream = async () => {
        const a = answers[Math.min(n++, answers.length - 1)]!
        const headers = new Headers()
        if (a.type !== '') headers.set('Content-Type', a.type)
        if (a.challenge !== undefined) headers.set('WWW-Authenticate', a.challenge)
        if (a.cf) headers.set('cf-mitigated', 'challenge')
        headers.set('Location', a.location)
        headers.set('X-Echo', a.location)
        return new Response([204, 304].includes(a.status) ? null : a.body, { status: a.status, headers })
      }
      const r = await detect(rig(upstream).ctx, url)
      // A same-origin move is the one address a server may name for `mcp` (an address, for the Admin to confirm): checked
      // as one here, then set aside, so the rest of the answer is held to the rule.
      if (r.ok && r.value.destinations.mcp !== url) {
        expect(new URL(r.value.destinations.mcp).origin).toBe(new URL(url).origin)
        expect(MCP_ADDRESS.test(r.value.destinations.mcp)).toBe(true)
        r.value.destinations.mcp = url
      }
      const text = JSON.stringify(r)
      expect(text).not.toContain(CANARY)
      if (r.ok) {
        expect(r.value.reason === null || (CONNECT_REASONS as readonly string[]).includes(r.value.reason)).toBe(true)
      } else if (r.error.code === 'connect_refused') {
        expect((CONNECT_REASONS as readonly string[]).map(c => `connect refused by the provider: ${c}`)).toContain(r.error.message)
      } else {
        expect(r.error).toEqual({ code: 'internal', message: 'internal error' })
      }
    },
  )

  it('every reason is a plain code the product accepts', () => {
    for (const c of CONNECT_REASONS) expect(c).toMatch(/^[a-z][a-z0-9_]{0,63}$/)
    expect(new Set(CONNECT_REASONS).size).toBe(CONNECT_REASONS.length)
  })
})

describe('a server that lists its tools to anyone but signs in for calls', () => {
  // Google's Workspace servers as read on 2026-12-14: no `server/discover`, `initialize` and `tools/list` answer with no
  // credential, and the resource metadata at the well-known address for the path names a login server.
  const endpoint = 'https://ws.example.com/mcp/v1'
  const prmAt = 'https://ws.example.com/.well-known/oauth-protected-resource/mcp/v1'
  const login = { issuer: 'https://login.example.com', authorization_endpoint: 'https://login.example.com/o/auth', token_endpoint: 'https://login.example.com/token', code_challenge_methods_supported: ['plain', 'S256'] }
  const world = (o: { prm?: unknown; doc?: Record<string, unknown> }): Upstream => async req => {
    if (req.method === 'POST') {
      const body = JSON.parse(await req.text()) as { id: number; method: string }
      if (body.method === 'server/discover') return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
      const result = body.method === 'tools/list' ? { tools: [{ name: 'send_message', inputSchema: { type: 'object' } }] } : { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } }
      return Response.json({ jsonrpc: '2.0', id: body.id, result })
    }
    if (req.url === prmAt && o.prm !== undefined) return Response.json(o.prm)
    if (req.url === 'https://login.example.com/.well-known/oauth-authorization-server' && o.doc !== undefined) return Response.json(o.doc)
    return new Response(null, { status: 404 })
  }
  const prm = (over: Record<string, unknown> = {}) => ({ resource: endpoint, authorization_servers: ['https://login.example.com'], scopes_supported: ['mail.send'], ...over })

  it('is a sign-in, never open: one with no registration needs the team\'s own app, one that takes our ID page signs in', async () => {
    expect(value(await detect(rig(world({ prm: prm(), doc: login })).ctx, endpoint))).toMatchObject({ outcome: 'signin_needs_app', era: 'legacy', destinations: { mcp: endpoint, issuer: 'https://login.example.com', metadata: [prmAt, 'https://login.example.com/.well-known/oauth-authorization-server'] } })
    expect(value(await detect(rig(world({ prm: prm(), doc: { ...login, client_id_metadata_document_supported: true } })).ctx, endpoint))).toMatchObject({ outcome: 'signin', era: 'legacy' })
  })

  it('metadata that says less still never reads as open: another resource, another issuer, or no login document is refused or a key', async () => {
    expect(refusedWith(await detect(rig(world({ prm: prm({ resource: 'https://other.example.com/mcp' }), doc: login })).ctx, endpoint))).toBe('metadata_mismatch')
    expect(refusedWith(await detect(rig(world({ prm: prm(), doc: { ...login, issuer: 'https://login.example.com/' } })).ctx, endpoint))).toBe('metadata_mismatch')
    expect(value(await detect(rig(world({ prm: prm() })).ctx, endpoint))).toMatchObject({ outcome: 'key' })
  })

  it('stays open when it publishes no resource metadata, or one that names no login server (the control)', async () => {
    expect(value(await detect(rig(world({})).ctx, endpoint))).toMatchObject({ outcome: 'open', era: 'legacy' })
    expect(value(await detect(rig(world({ prm: prm({ authorization_servers: [] }) })).ctx, endpoint))).toMatchObject({ outcome: 'open', era: 'legacy' })
    expect(value(await detect(rig(world({ prm: { resource: endpoint } })).ctx, endpoint))).toMatchObject({ outcome: 'open', era: 'legacy' })
  })

  it('stays open when its resource metadata body is not a JSON object', async () => {
    expect(value(await detect(rig(world({ prm: [1] })).ctx, endpoint))).toMatchObject({ outcome: 'open', era: 'legacy' })
  })
})

describe('the catalog\'s servers, replayed from their metadata as read on the day (shared/catalog.ts)', () => {
  /** A server answering as the catalog entry's metadata says: the challenge, its resource metadata, its login server's document. */
  const replay = (key: 'airtable' | 'stripe', resource: string, resourceMetadata: string, documentAt: string): Upstream => {
    const e = catalogEntry(key)!
    return async req => {
      if (req.method === 'POST') return new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadata}"` } })
      if (req.url === resourceMetadata) return Response.json({ resource, authorization_servers: [e.signIn.issuer] })
      if (req.url === documentAt) {
        return Response.json({ issuer: e.signIn.issuer, authorization_endpoint: e.signIn.authorize, token_endpoint: e.signIn.token, registration_endpoint: e.signIn.registration, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: e.client !== 'dcr' })
      }
      return new Response(null, { status: 404 })
    }
  }

  it('Airtable: a resource with no path covers the endpoint on its origin, and its issuer\'s path is inserted after the well-known prefix', async () => {
    const upstream = replay('airtable', 'https://mcp.airtable.com', 'https://mcp.airtable.com/.well-known/oauth-protected-resource', 'https://airtable.com/.well-known/oauth-authorization-server/oauth2/v1')
    const { seen, ctx } = rig(upstream)
    const found = value(await detectConnection(ctx, { url: 'https://mcp.airtable.com/mcp' }, { manifests: [] }))
    expect(found).toMatchObject({ outcome: 'signin', destinations: { issuer: 'https://airtable.com/oauth2/v1', authorize: 'https://airtable.com/oauth2/v1/authorize', registration: 'https://airtable.com/oauth2/v1/register' } })
    // RFC 8414 section 3.1: the issuer's path after the well-known prefix, never the origin's root document.
    expect(seen.map(s => s.url)).toContain('https://airtable.com/.well-known/oauth-authorization-server/oauth2/v1')
    expect(seen.map(s => s.url)).not.toContain('https://airtable.com/.well-known/oauth-authorization-server')
    // Control: another origin's endpoint is not covered by it.
    expect(refusedWith(await detectConnection(rig(upstream).ctx, { url: 'https://mcp2.airtable.com/mcp' }, { manifests: [] }))).toBe('metadata_mismatch')
  })

  it('Stripe: an endpoint with no path matches its resource spelled without the slash, and the issuer path /mcp is inserted', async () => {
    const upstream = replay('stripe', 'https://mcp.stripe.com', 'https://mcp.stripe.com/.well-known/oauth-protected-resource', 'https://access.stripe.com/.well-known/oauth-authorization-server/mcp')
    const { seen, ctx } = rig(upstream)
    const found = value(await detectConnection(ctx, { url: 'https://mcp.stripe.com' }, { manifests: MANIFESTS }))
    expect(found).toMatchObject({ outcome: 'signin', destinations: { mcp: 'https://mcp.stripe.com/', issuer: 'https://access.stripe.com/mcp', token: 'https://access.stripe.com/mcp/oauth2/token' } })
    expect(seen.map(s => s.url)).toContain('https://access.stripe.com/.well-known/oauth-authorization-server/mcp')
  })

  it('a server deferred for later (Xero, Canva, Intercom, Square) is refused not_approved before any request: any spelling of its address, and Intercom\'s EU and SSE addresses', async () => {
    const closed = CATALOG.filter(e => e.closed !== undefined)
    expect(closed.map(e => e.key)).toEqual(['xero', 'canva', 'intercom', 'square'])
    const spellings = (a: string): string[] => {
      const u = new URL(a)
      const upper = `https://${u.host.toUpperCase()}${u.pathname}`
      return [a, upper, `${a}/`, `${a}?ref=inhouse`, `${upper}/?ref=inhouse`]
    }
    const addresses = closed.flatMap(e => [e.endpoint, ...(e.alsoAt ?? [])])
    expect(addresses).toEqual(expect.arrayContaining(['https://mcp.eu.intercom.com/mcp', 'https://mcp.eu.intercom.com/sse', 'https://mcp.intercom.com/sse']))
    for (const url of addresses.flatMap(spellings)) {
      const { seen, ctx } = rig(async () => new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } }))
      expect(refusedWith(await detectConnection(ctx, { url }, { manifests: MANIFESTS })), url).toBe('not_approved')
      expect(seen, url).toEqual([])
    }
    // The control: another path on the same host, or a host that only starts like one, is no closed address and is asked.
    for (const url of ['https://mcp.intercom.com/mcp/other', 'https://mcp.squareup.com.example/mcp']) {
      const { seen, ctx } = rig(async () => new Response(null, { status: 404 }))
      const r = await detectConnection(ctx, { url }, { manifests: MANIFESTS })
      expect(r.ok ? '' : (r.error as { message: string }).message, url).not.toContain('not_approved')
      expect(seen.length, url).toBeGreaterThan(0)
    }
  })
})
