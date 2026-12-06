// The three security exceptions, E8, E9 and E11, over real connection objects and the fixture
// login server, in plain Node. E8 and E9 run with profiles of the shipped kind pinned to the fixture login server (a
// deployment carries only the Microsoft ones); every negative control runs in the same world as a passing sign-in.
//
// Ways it can fail, written first (planted failures, and the brief):
//  1. a template match that takes any tenant (another tenant's sign-in accepted; a shared name taken as a tenant);
//  2. a template from another origin, or the template on the pinned origin under another path, taken;
//  3. `resource` dropped for a generic server (or on one leg of the named one, so its code or renewal is refused);
//  4. a generic server's `invalid_target` retried without `resource`;
//  5. the named profile's resource metadata not held to our endpoint, or its token sent anywhere else;
//  6. a present `iss` ignored: when it wasn't advertised, or when the issuer was derived (E8) rather than published.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E8_OTHER_TENANT, E8_TENANT, endpointBaseOf, issuerOf, recordedIssuerOf, type ProfileId } from '../../../test/upstreams/mcp/as'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { HOSTS } from '../../../test/upstreams/mcp/wire'
import type { ConnectionDestinations, HubResult } from '../../index/contract'
import { fixtures, LOGIN, LOGIN_FOREIGN, MODERN } from '../../testing/fixtures/kit'
import { prepareConnection } from '../../connections/gateway'
import { connectionHooks, objectOps } from '../../connections/hooks'
import type { ConnectionRecord } from '../../connections/record'
import { ConnWorld, inhouse, server } from '../../connections/testing/kit'
import { OAUTH_EXCEPTIONS } from '../exceptions'
import { omitsResource, PROVIDER_PROFILES, templateIssuerFor, templateIssuerOf, type NoResourceProfile, type ProviderProfile, type TemplateIssuerProfile } from './index'
import { MICROSOFT_ENTRA_TEMPLATE_ISSUER, MICROSOFT_V2_NO_RESOURCE } from './microsoft'

const ENDPOINT = (p: ProfileId) => `${MODERN}/as/${p}/mcp`
const PRM = (p: ProfileId) => `${MODERN}/.well-known/oauth-protected-resource/as/${p}/mcp`

/** E8's kind, pinned to the fixture login server (e8 and e8-other publish their templates there). */
const FIXTURE_TEMPLATE: TemplateIssuerProfile = { ...MICROSOFT_ENTRA_TEMPLATE_ISSUER, id: 'fixture-template-issuer', origin: LOGIN, templates: ['/e8/{tenantid}/v2.0', '/e8-other/{tenantid}/v2.0'], shared: ['common'] }
/** E9's kind, pinned to the fixture's `e9` issuer. */
const FIXTURE_NO_RESOURCE: NoResourceProfile = { ...MICROSOFT_V2_NO_RESOURCE, id: 'fixture-no-resource', origin: LOGIN, issuers: ['/e9'] }
const FIXTURE_PROFILES: readonly ProviderProfile[] = [FIXTURE_TEMPLATE, FIXTURE_NO_RESOURCE]

const GUID = '0b5c1f4e-1a2b-4c3d-8e9f-0123456789ab'
const MS = 'https://login.microsoftonline.com'

/** A template profile's binding: the connection's issuer names one tenant; discovery goes where the resource says. */
function templateDestinations(p: ProfileId, issuer: string): ConnectionDestinations {
  const ep = endpointBaseOf(p)
  const discovery = new URL(issuerOf(p).replace('{tenantid}', 'common'))
  return {
    mcp: ENDPOINT(p),
    // The resource metadata, and OpenID discovery by appending under the shared address (the fixture serves only that).
    metadata: [PRM(p), `${discovery.origin}${discovery.pathname}/.well-known/openid-configuration`],
    issuer,
    authorize: `${ep}/authorize`,
    token: `${ep}/token`,
    registration: `${ep}/register`,
    revoke: `${ep}/revoke`,
  }
}

/** A plain profile's binding (the issuer published as itself). */
function plainDestinations(p: ProfileId): ConnectionDestinations {
  const ep = endpointBaseOf(p)
  const iu = new URL(issuerOf(p))
  return {
    mcp: ENDPOINT(p),
    metadata: [PRM(p), `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
    issuer: issuerOf(p),
    authorize: `${ep}/authorize`,
    token: `${ep}/token`,
    registration: `${ep}/register`,
    revoke: `${ep}/revoke`,
  }
}

type Seen = { url: string; bearer: boolean }
type World = { w: ConnWorld; fx: McpFixtures; seen: Seen[] }

/** A world whose upstream records where each request went and whether it carried a bearer token. */
function world(profiles: readonly ProviderProfile[] | undefined = FIXTURE_PROFILES, rewrite?: (req: Request, fx: McpFixtures) => Promise<Response> | null): World {
  const fx = fixtures()
  const seen: Seen[] = []
  const w = new ConnWorld(async req => {
    seen.push({ url: req.url, bearer: /^Bearer /i.test(req.headers.get('Authorization') ?? '') })
    return rewrite?.(req, fx) ?? fx.fetch(req)
  })
  w.ops = objectOps
  w.hooks = { ...connectionHooks }
  w.providerProfiles = profiles
  w.clock.ms = Date.UTC(2026, 10, 29, 9, 0, 0)
  fx.setClock(w.clock.ms)
  return { w, fx, seen }
}

async function prep(w: ConnWorld, slug: string, d: ConnectionDestinations): Promise<string> {
  const r = await prepareConnection(w.deps(), server, { actor: inhouse, slug, adminMaySignIn: false, binding: { transport: 'https', path: 'signin', destinations: d, settings: {} } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return `mcp:${slug}`
}

const start = (w: ConnWorld, accountId: string) => w.deps().hooks.startConnectionSignIn({ deps: w.deps() }, { actor: inhouse, accountId })

function authorizeUrlOf(r: HubResult<unknown>): URL {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return new URL((r as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl)
}

/** The "person" at the login server: GET the authorize address, read the redirect back. */
async function authorize(fx: McpFixtures, url: URL | string): Promise<URL> {
  const res = await fx.fetch(new Request(url))
  expect(res.status, await res.clone().text()).toBe(302)
  return new URL(res.headers.get('Location')!)
}

const issOf = (cb: URL): string[] | null => (cb.searchParams.getAll('iss').length > 0 ? cb.searchParams.getAll('iss') : null)

const complete = (w: ConnWorld, id: string, cb: URL, iss: string[] | null = issOf(cb)) =>
  w.core(id).completeConnect({ state: cb.searchParams.get('state')!, code: cb.searchParams.get('code')!, memberId: inhouse.memberId, actorKind: 'inhouse', iss })

const fail = (w: ConnWorld, id: string, cb: URL, iss: string[] | null = issOf(cb)) =>
  w.core(id).failConnect({ state: cb.searchParams.get('state')!, memberId: inhouse.memberId, actorKind: 'inhouse', iss })

const refusedWith = (r: HubResult<unknown>): string => {
  expect(r.ok, JSON.stringify(r)).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code, JSON.stringify(r)).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}

const raw = (w: ConnWorld, id: string) => w.raw(id) as ConnectionRecord

/** The shared discovery document a template profile's binding lists (OpenID discovery by appending). */
const sharedDocOf = (p: ProfileId) => `${LOGIN}/${p}/common/v2.0/.well-known/openid-configuration`

/** A rewrite that serves the shared document without `authorization_response_iss_parameter_supported` (as Entra's does). */
const unadvertised = (p: ProfileId) => (req: Request, f: McpFixtures): Promise<Response> | null => {
  if (req.url !== sharedDocOf(p)) return null
  return f.fetch(req).then(async res => {
    const { authorization_response_iss_parameter_supported: _dropped, ...doc } = (await res.json()) as Record<string, unknown>
    return Response.json(doc)
  })
}

/** Marks a signed-in connection live (the Inhouse team's confirm, outside this package). */
function goLive(w: ConnWorld, id: string): void {
  w.store(id).put('record', { ...raw(w, id), state: 'live' })
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('the table: twelve rows, three security exceptions, two of them named profiles', () => {
  it('E8 and E9 name the two shipped profiles; E11 has none; every other row is M4-O2s', () => {
    expect(OAUTH_EXCEPTIONS.map(r => r.id)).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9', 'E10', 'E11', 'E12'])
    expect(PROVIDER_PROFILES.map(p => [p.exception, p.id])).toEqual([
      ['E8', 'microsoft-entra-template-issuer'],
      ['E9', 'microsoft-v2-no-resource'],
    ])
    const profiled = OAUTH_EXCEPTIONS.filter(r => r.handler === 'profile')
    expect(profiled.map(r => [r.id, r.profile])).toEqual(PROVIDER_PROFILES.map(p => [p.exception, p.id]))
    expect(OAUTH_EXCEPTIONS.filter(r => r.security).map(r => [r.id, r.handler])).toEqual([['E8', 'profile'], ['E9', 'profile'], ['E11', 'flow']])
    expect(OAUTH_EXCEPTIONS.filter(r => !r.security && r.profile !== undefined)).toEqual([])
  })
})

describe('providerProfiles is a test seam only', () => {
  it('no deployable hub file passes it: only the seam (core.ts, hooks.ts, flow.ts, the profiles header) and the test kit name it', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url).href)
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('node_modules'))
    // SignInCore is split across signin/core.ts and its signin/core-*.ts parts: together they are the one seam file.
    const corePart = /^signin\/core(-[a-z]+)?\.ts$/
    expect(files.filter(f => corePart.test(f)).length, 'every part of the core was read').toBeGreaterThan(1)
    const naming = [...new Set(files.filter(f => readFileSync(join(root, f), 'utf8').includes('providerProfiles')).map(f => (corePart.test(f) ? 'signin/core.ts' : f)))].sort()
    expect(naming).toEqual(['connections/hooks.ts', 'connections/testing/kit.ts', 'oauth/flow.ts', 'oauth/providers/index.ts', 'signin/core.ts'])
    for (const f of ['signin/signin.ts', 'oauth/entry.ts']) expect(readFileSync(join(root, f), 'utf8')).not.toContain('providerProfiles')
  })
})

describe('E8: the shipped profile fits Microsoft\'s shape (read live 2026-11-29)', () => {
  it('a tenant issuer on the pinned origin matches; discovery may name common or organizations; the template is exact', () => {
    const m = templateIssuerFor(`${MS}/${GUID}/v2.0`, PROVIDER_PROFILES)
    expect(m).toMatchObject({ published: `${MS}/{tenantid}/v2.0`, tenant: GUID, issuer: `${MS}/${GUID}/v2.0`, discovery: [`${MS}/common/v2.0`, `${MS}/organizations/v2.0`] })
    expect(templateIssuerOf(m!, `${MS}/common/v2.0`, `${MS}/{tenantid}/v2.0`)).toBe(`${MS}/${GUID}/v2.0`)
    expect(templateIssuerOf(m!, `${MS}/organizations/v2.0`, `${MS}/{tenantid}/v2.0`)).toBe(`${MS}/${GUID}/v2.0`)
  })

  it('negative controls: no concrete tenant, another origin or path, or another spelling is never matched', () => {
    for (const issuer of [
      `${MS}/common/v2.0`,
      `${MS}/organizations/v2.0`,
      `${MS}/consumers/v2.0`,
      `${MS}/contoso.onmicrosoft.com/v2.0`,
      `${MS}/${GUID.toUpperCase()}/v2.0`,
      `${MS}/%7Btenantid%7D/v2.0`,
      `${MS}/${GUID}/v2.0/`,
      `${MS}/${GUID}/oauth2/v2.0`,
      `${MS}/${GUID}`,
      `http://login.microsoftonline.com/${GUID}/v2.0`,
      `https://login.microsoftonline.us/${GUID}/v2.0`,
      `https://login.microsoftonline.com.evil.example/${GUID}/v2.0`,
      `${MS}/${GUID}/v2.0?x=1`,
    ]) {
      expect(templateIssuerFor(issuer, PROVIDER_PROFILES), issuer).toBeNull()
    }
  })

  it('negative controls: discovery elsewhere, or a template not exactly the profile\'s, binds nothing', () => {
    const m = templateIssuerFor(`${MS}/${GUID}/v2.0`, PROVIDER_PROFILES)!
    for (const [at, published] of [
      [`${MS}/consumers/v2.0`, `${MS}/{tenantid}/v2.0`],
      [`${MS}/${GUID}/v2.0`, `${MS}/{tenantid}/v2.0`],
      [`${MS}/common/v2.0/`, `${MS}/{tenantid}/v2.0`],
      [`https://login.microsoftonline.us/common/v2.0`, `${MS}/{tenantid}/v2.0`],
      [`${MS}/common/v2.0`, `${MS}/{tenantid}/v2.0/`],
      [`${MS}/common/v2.0`, `https://login.microsoftonline.us/{tenantid}/v2.0`],
      [`${MS}/common/v2.0`, `${MS}/${E8_OTHER_TENANT}/v2.0`],
      [`${MS}/common/v2.0`, `${MS}/%7Btenantid%7D/v2.0`],
    ] as const) {
      expect(templateIssuerOf(m, at, published), `${at} ${published}`).toBeNull()
    }
  })
})

describe('E9: the shipped profile fits Microsoft\'s v2.0 shape', () => {
  it('a tenant issuer leaves resource out; every other issuer keeps it', () => {
    expect(omitsResource(`${MS}/${GUID}/v2.0`, PROVIDER_PROFILES)).toBe(true)
    for (const issuer of [`${MS}/common/v2.0`, `${MS}/${GUID}/v2.0/`, `${MS}/${GUID}`, `https://login.microsoftonline.us/${GUID}/v2.0`, issuerOf('std'), issuerOf('e9')]) {
      expect(omitsResource(issuer, PROVIDER_PROFILES), issuer).toBe(false)
    }
  })

  it('a fixed issuer path matches only itself, on its own origin', () => {
    expect(omitsResource(`${LOGIN}/e9`, FIXTURE_PROFILES)).toBe(true)
    for (const issuer of [`${LOGIN}/e9/`, `${LOGIN}/e9x`, `${LOGIN}/e9/more`, `${LOGIN_FOREIGN}/e9`, `${LOGIN}/std`]) expect(omitsResource(issuer, FIXTURE_PROFILES), issuer).toBe(false)
  })
})

describe('E8 over the fixture login server (a template issuer, Microsoft-like)', () => {
  it('works: discovery at the shared address publishes the template; the sign-in binds the connection\'s tenant and `iss` matches it exactly', async () => {
    const { w, fx } = world()
    const tenantIssuer = recordedIssuerOf('e8')
    expect(tenantIssuer).toBe(`${LOGIN}/e8/${E8_TENANT}/v2.0`)
    const id = await prep(w, 'tplok', templateDestinations('e8', tenantIssuer))
    const at = authorizeUrlOf(await start(w, id))
    expect(at.origin + at.pathname).toBe(`${endpointBaseOf('e8')}/authorize`)
    expect(at.searchParams.get('resource')).toBe(ENDPOINT('e8'))
    const cb = await authorize(fx, at)
    expect(issOf(cb)).toEqual([tenantIssuer])
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    expect(raw(w, id).token).not.toBeNull()
    goLive(w, id)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
  })

  it('negative control: another tenant signs in (e8-other) and is refused before the exchange', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'tplother', templateDestinations('e8-other', recordedIssuerOf('e8-other', E8_TENANT)))
    const cb = await authorize(fx, authorizeUrlOf(await start(w, id)))
    expect(issOf(cb)).toEqual([recordedIssuerOf('e8-other', E8_OTHER_TENANT)])
    expect(refusedWith(await complete(w, id, cb))).toBe('issuer_mismatch')
    expect(fx.as.tokenRequests).toEqual([])
    expect(raw(w, id).token).toBeNull()
  })

  it('negative control: with `iss` unadvertised (as Entra), another tenant\'s callback with no `iss` is refused; `iss` is the only tenant check', async () => {
    const { w, fx } = world(FIXTURE_PROFILES, unadvertised('e8-other'))
    const id = await prep(w, 'tplnoiss', templateDestinations('e8-other', recordedIssuerOf('e8-other', E8_TENANT)))
    const cb = await authorize(fx, authorizeUrlOf(await start(w, id)))
    // The callback comes from another tenant; its `iss` is dropped (omitted by the server, or stripped on the way).
    expect(issOf(cb)).toEqual([recordedIssuerOf('e8-other', E8_OTHER_TENANT)])
    expect(refusedWith(await complete(w, id, cb, null))).toBe('issuer_mismatch')
    expect(fx.as.tokenRequests).toEqual([])
    expect(raw(w, id).token).toBeNull()
    // The control: the same unadvertised document, the right tenant sending a matching `iss`, signs in.
    const ok = world(FIXTURE_PROFILES, unadvertised('e8'))
    const id2 = await prep(ok.w, 'tplnoissok', templateDestinations('e8', recordedIssuerOf('e8')))
    const cb2 = await authorize(ok.fx, authorizeUrlOf(await start(ok.w, id2)))
    expect(await complete(ok.w, id2, cb2)).toEqual({ ok: true, value: { accountId: id2 } })
  })

  it('negative control: a connection naming another tenant than the one that signs in is refused', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'tplnamed', templateDestinations('e8', recordedIssuerOf('e8', E8_OTHER_TENANT)))
    const cb = await authorize(fx, authorizeUrlOf(await start(w, id)))
    expect(refusedWith(await complete(w, id, cb))).toBe('issuer_mismatch')
    expect(fx.as.tokenRequests).toEqual([])
  })

  it('negative control: a connection naming no concrete tenant (the shared name, the template) never starts', async () => {
    const { w, fx } = world()
    // The template itself isn't even an address prepare takes.
    const asIs = await prepareConnection(w.deps(), server, { actor: inhouse, slug: 'tpltemplate', adminMaySignIn: false, binding: { transport: 'https', path: 'signin', destinations: templateDestinations('e8', issuerOf('e8')), settings: {} } })
    expect(asIs).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    // No profile matches these, so the SDK's echo check stands and refuses the published template.
    for (const [slug, issuer] of [['tplcommon', `${LOGIN}/e8/common/v2.0`], ['tplencoded', `${LOGIN}/e8/%7Btenantid%7D/v2.0`], ['tplnotguid', `${LOGIN}/e8/contoso/v2.0`]] as const) {
      const id = await prep(w, slug, templateDestinations('e8', issuer))
      expect(refusedWith(await start(w, id)), issuer).toBe('metadata_unreadable')
    }
    expect(fx.as.tokenRequests).toEqual([])
  })

  it('negative control: a template from another login origin no profile pins (e8-foreign) never starts', async () => {
    const { w } = world()
    const foreign = recordedIssuerOf('e8-foreign')
    expect(new URL(foreign).origin).toBe(LOGIN_FOREIGN)
    const id = await prep(w, 'tplforeign', templateDestinations('e8-foreign', foreign))
    expect(refusedWith(await start(w, id))).toBe('metadata_unreadable')
    // The control: the same server's issuer is matched only by a profile pinned to its own origin.
    const pinnedHere: TemplateIssuerProfile = { ...FIXTURE_TEMPLATE, templates: [...FIXTURE_TEMPLATE.templates, '/e8-foreign/{tenantid}/v2.0'] }
    expect(templateIssuerFor(foreign, [pinnedHere])).toBeNull()
    const pinnedThere: TemplateIssuerProfile = { ...FIXTURE_TEMPLATE, origin: LOGIN_FOREIGN, templates: ['/e8-foreign/{tenantid}/v2.0'] }
    const w2 = world([pinnedThere]).w
    const id2 = await prep(w2, 'tplforeignok', templateDestinations('e8-foreign', foreign))
    expect(authorizeUrlOf(await start(w2, id2)).host).toBe(new URL(LOGIN_FOREIGN).host)
  })

  it('a matched profile whose resource names the tenant issuer itself takes the generic path, with the exact echo the SDK skipped', async () => {
    const tenantIssuer = recordedIssuerOf('e8')
    const doc = `${tenantIssuer}/.well-known/openid-configuration`
    const run = async (slug: string, spelling: string) => {
      const { w } = world(FIXTURE_PROFILES, (req, f) => {
        if (req.url === PRM('e8')) return f.fetch(req).then(async res => Response.json({ ...((await res.json()) as object), authorization_servers: [tenantIssuer] }))
        if (req.url === doc) return f.fetch(new Request(`${LOGIN}/e8/common/v2.0/.well-known/openid-configuration`)).then(async res => Response.json({ ...((await res.json()) as object), issuer: spelling }))
        return null
      })
      const id = await prep(w, slug, { ...templateDestinations('e8', tenantIssuer), metadata: [PRM('e8'), doc] })
      return start(w, id)
    }
    expect(authorizeUrlOf(await run('tplexact', tenantIssuer)).host).toBe(HOSTS.login)
    // Another spelling of the same address (the host's case) is the same to `sameAddress`, never to the echo.
    expect(refusedWith(await run('tplspelling', tenantIssuer.replace(HOSTS.login, HOSTS.login.toUpperCase())))).toBe('signin_changed')
  })

  it('negative control: with no profile (the shipped list) the fixture template is refused, so the skip is never global', async () => {
    const { w } = world(PROVIDER_PROFILES)
    const id = await prep(w, 'tplshipped', templateDestinations('e8', recordedIssuerOf('e8')))
    expect(refusedWith(await start(w, id))).toBe('metadata_unreadable')
  })
})

describe('E9 over the fixture login server (a server that refuses `resource`)', () => {
  it('works: resource is left out of the authorize, code and renewal requests, and the token goes only to our endpoint', async () => {
    const { w, fx, seen } = world()
    const id = await prep(w, 'nores', plainDestinations('e9'))
    const at = authorizeUrlOf(await start(w, id))
    expect(at.searchParams.has('resource')).toBe(false)
    const cb = await authorize(fx, at)
    expect(cb.searchParams.get('code')).toBeTruthy()
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    goLive(w, id)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    // A renewal, past the token's expiry.
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    expect(fx.as.tokenRequests.map(t => [t.grant, t.resourceSent, t.outcome])).toEqual([
      ['authorization_code', false, 'ok'],
      ['refresh_token', false, 'ok'],
    ])
    const bearers = seen.filter(s => s.bearer).map(s => s.url)
    expect(bearers.length).toBeGreaterThan(0)
    expect(new Set(bearers)).toEqual(new Set([ENDPOINT('e9')]))
  })

  it('negative control: the named profile\'s resource metadata must still name our endpoint', async () => {
    const elsewhere = `${MODERN}/as/std/mcp`
    const { w, fx } = world(FIXTURE_PROFILES, (req, f) => {
      if (req.url !== PRM('e9')) return null
      return f.fetch(req).then(async res => new Response(JSON.stringify({ ...((await res.json()) as object), resource: elsewhere }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    })
    const id = await prep(w, 'noresprm', plainDestinations('e9'))
    expect(refusedWith(await start(w, id))).toBe('metadata_mismatch')
    expect(fx.as.tokenRequests).toEqual([])
  })

  it('negative control: a generic server (no profile) keeps resource, and its invalid_target is never retried without it', async () => {
    const { w, fx, seen } = world(PROVIDER_PROFILES)
    const id = await prep(w, 'generic', plainDestinations('e9'))
    const at = authorizeUrlOf(await start(w, id))
    expect(at.searchParams.get('resource')).toBe(ENDPOINT('e9'))
    // The authorize leg: the login server answers invalid_target; the error reply is a refusal, never a second try.
    const cb = await authorize(fx, at)
    expect(cb.searchParams.get('error')).toBe('invalid_target')
    expect(await fail(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    // The token leg: a code got without `resource` (a server that only checks it there) is exchanged with it, once.
    const stripped = new URL(authorizeUrlOf(await start(w, id)))
    stripped.searchParams.delete('resource')
    const cb2 = await authorize(fx, stripped)
    expect(refusedWith(await complete(w, id, cb2))).toBe('signin_refused')
    expect(fx.as.tokenRequests.map(t => [t.grant, t.resourceSent, t.outcome])).toEqual([['authorization_code', true, 'invalid_target']])
    expect(raw(w, id).token).toBeNull()
    // The hub itself asked the token endpoint once, never again without `resource`.
    expect(seen.filter(s => s.url === `${endpointBaseOf('e9')}/token`)).toHaveLength(1)
  })

  it('negative control: a clean generic server still gets resource on every leg', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'genericstd', plainDestinations('std'))
    const at = authorizeUrlOf(await start(w, id))
    expect(at.searchParams.get('resource')).toBe(ENDPOINT('std'))
    expect(await complete(w, id, await authorize(fx, at))).toEqual({ ok: true, value: { accountId: id } })
    goLive(w, id)
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    expect((await w.core(id).connectionCall(id, { kind: 'list' })).ok).toBe(true)
    expect(fx.as.tokenRequests.map(t => [t.grant, t.resourceSent])).toEqual([['authorization_code', true], ['refresh_token', true]])
  })
})

describe('E11: a present `iss` is always compared exactly, whether the issuer was published or derived', () => {
  const published: { profile: ProfileId; iss: (issuer: string) => string[] | null; want: 'ok' | 'issuer_mismatch'; row: string }[] = [
    { profile: 'std', iss: i => [i], want: 'ok', row: 'advertised, equal' },
    { profile: 'std', iss: i => [`${i}/`], want: 'issuer_mismatch', row: 'advertised, a trailing slash' },
    { profile: 'std', iss: () => [issuerOf('e11-match')], want: 'issuer_mismatch', row: 'advertised, another issuer' },
    { profile: 'e11', iss: i => [`${i}/`], want: 'issuer_mismatch', row: 'not advertised, a trailing slash (Google-like)' },
    { profile: 'e11', iss: () => [issuerOf('std')], want: 'issuer_mismatch', row: 'not advertised, another issuer' },
    { profile: 'e11-match', iss: i => [i], want: 'ok', row: 'not advertised, equal' },
    { profile: 'e11-match', iss: () => null, want: 'ok', row: 'not advertised, absent' },
  ]
  for (const [n, c] of published.entries()) {
    it(`published issuer, success reply, ${c.row}: ${c.want}`, async () => {
      const { w, fx } = world()
      const id = await prep(w, `pub${n}`, plainDestinations(c.profile))
      const cb = await authorize(fx, authorizeUrlOf(await start(w, id)))
      const r = await complete(w, id, cb, c.iss(issuerOf(c.profile)))
      if (c.want === 'ok') expect(r).toEqual({ ok: true, value: { accountId: id } })
      else {
        expect(refusedWith(r)).toBe('issuer_mismatch')
        expect(fx.as.tokenRequests).toEqual([])
      }
    })
  }

  const tenantIssuer = recordedIssuerOf('e8')
  const derived: { iss: string[] | null; want: 'ok' | 'issuer_mismatch'; row: string; unadvertised?: true }[] = [
    { iss: [tenantIssuer], want: 'ok', row: 'the tenant issuer, equal' },
    { iss: [issuerOf('e8')], want: 'issuer_mismatch', row: 'the template itself' },
    { iss: [`${tenantIssuer}/`], want: 'issuer_mismatch', row: 'a trailing slash' },
    { iss: [recordedIssuerOf('e8', E8_OTHER_TENANT)], want: 'issuer_mismatch', row: 'another tenant' },
    { iss: [`${LOGIN}/e8/common/v2.0`], want: 'issuer_mismatch', row: 'the shared discovery address' },
    { iss: [tenantIssuer.toUpperCase()], want: 'issuer_mismatch', row: 'another spelling (no normalising)' },
    { iss: null, want: 'issuer_mismatch', row: 'absent, while advertised' },
    { iss: null, want: 'issuer_mismatch', row: 'absent, unadvertised (required on the template branch, #811)', unadvertised: true },
    { iss: [tenantIssuer], want: 'ok', row: 'the tenant issuer, unadvertised', unadvertised: true },
  ]
  for (const [n, c] of derived.entries()) {
    it(`derived issuer (E8), success reply, ${c.row}: ${c.want}`, async () => {
      const { w, fx } = world(FIXTURE_PROFILES, c.unadvertised ? unadvertised('e8') : undefined)
      const id = await prep(w, `der${n}`, templateDestinations('e8', tenantIssuer))
      const cb = await authorize(fx, authorizeUrlOf(await start(w, id)))
      const r = await complete(w, id, cb, c.iss)
      if (c.want === 'ok') expect(r).toEqual({ ok: true, value: { accountId: id } })
      else {
        expect(refusedWith(r)).toBe('issuer_mismatch')
        expect(fx.as.tokenRequests).toEqual([])
      }
    })
  }

  it('the error reply too: a wrong `iss` is refused for a published (unadvertised) and a derived issuer; a matching one is a plain refusal', async () => {
    const { w, fx } = world()
    for (const [slug, d, right, wrong] of [
      ['errpub', plainDestinations('e11'), issuerOf('e11'), `${issuerOf('e11')}/`],
      ['errder', templateDestinations('e8', tenantIssuer), tenantIssuer, issuerOf('e8')],
    ] as const) {
      const id = await prep(w, slug, d)
      const cb = await authorize(fx, authorizeUrlOf(await start(w, id)))
      expect(refusedWith(await fail(w, id, cb, [wrong]))).toBe('issuer_mismatch')
      const cb2 = await authorize(fx, authorizeUrlOf(await start(w, id)))
      expect(await fail(w, id, cb2, [right])).toEqual({ ok: true, value: { accountId: id } })
    }
  })
})
