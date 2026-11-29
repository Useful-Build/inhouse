// Stage 1 M4-X (N40, W1): the hub enforces the Admin's right on its own, with the product bypassed. Called straight through
// the Worker's ConnectGateway exports (as a product that skipped its own check would), in workerd, with the real SignIn
// objects and the fixture servers. Ways it can fail, written first (each a planted break in the PR body):
//  1. an Admin starts a sign-in, or gives a key, on a connection prepared with "an Admin may give the login" off;
//  2. an Admin does so on a connection that waits for the other kind, or for nothing (it has its credential);
//  3. an Admin gives a hand-registered app, or reaches any method the Inhouse team alone may call;
//  4. a refused Admin changes the connection (its generation, state or revision).
// The same rule at a sign-in's return (another person, another kind, the right switched off before the code leaves) is
// hub/oauth/flow.test.ts's ("who signs in, and where they come back"; "#795 round 1": the right withdrawn during the return).
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../index/contract'
import { endpointBaseOf, issuerOf } from '../../test/upstreams/mcp/as'
import { HOSTS } from '../../test/upstreams/mcp/wire'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-m4x' }
type Method = (scope: CallerScope, req?: unknown) => Promise<HubResult<unknown>>
const connect = (exports as unknown as Record<'ConnectGateway', Record<string, Method>>).ConnectGateway
const inhouse = { kind: 'inhouse', memberId: 'mem_test_m4x' }
const admin = { kind: 'admin', memberId: 'mem_test_m4x_admin' }
const ACTOR = { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } }
/** The fixture's invented key (test/upstreams/mcp/helpdesk.ts), written out here. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
const MODERN = `https://${HOSTS.modern}`
const iu = new URL(issuerOf('std'))
const SIGNIN = {
  transport: 'https', path: 'signin', settings: {},
  destinations: {
    mcp: `${MODERN}/as/std/mcp`,
    metadata: [`${MODERN}/.well-known/oauth-protected-resource/as/std/mcp`, `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
    issuer: issuerOf('std'), authorize: `${endpointBaseOf('std')}/authorize`, token: `${endpointBaseOf('std')}/token`,
    registration: `${endpointBaseOf('std')}/register`, revoke: `${endpointBaseOf('std')}/revoke`,
  },
}
const KEY = {
  transport: 'https', path: 'key', settings: {}, key: { header: 'X-Api-Key', prefix: '' },
  destinations: { mcp: `https://${HOSTS.helpdesk}/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
}

async function prepare(slug: string, binding: unknown, adminMaySignIn: boolean): Promise<string> {
  const r = await connect.prepareConnection!(server, { actor: inhouse, slug, adminMaySignIn, binding })
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true })
  return `mcp:${slug}`
}
const view = async (accountId: string) => {
  const r = (await connect.getConnection!(server, { actor: inhouse, accountId })) as HubResult<{ generation: number; policyRev: number; state: string }>
  if (!r.ok) throw new Error(JSON.stringify(r))
  return { generation: r.value.generation, policyRev: r.value.policyRev, state: r.value.state }
}
const start = (accountId: string, who = admin) => connect.startConnectionSignIn!(server, { actor: who, accountId })
const giveKey = (accountId: string, who = admin, credential: unknown = { kind: 'key', key: HELPDESK_KEY }) => connect.setConnectionCredential!(server, { actor: who, accountId, credential })

describe('the hub refuses an Admin on its own (the product bypassed)', () => {
  it('a sign-in: refused on a connection not prepared for an Admin, or not waiting for a login; started where it is (failures 1, 2, 4)', async () => {
    const off = await prepare('wkxsignoff', SIGNIN, false)
    const before = await view(off)
    expect(await start(off)).toEqual(ACTOR)
    expect(await view(off)).toEqual(before)
    // The other kind: a sign-in on a key connection prepared for an Admin.
    const key = await prepare('wkxsignkey', KEY, true)
    expect(await start(key)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    // The control: prepared for an Admin and waiting for a login, the same call starts (the brand's return address).
    const on = await prepare('wkxsignon', SIGNIN, true)
    const started = await start(on)
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true })
    expect(new URL((started as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl).searchParams.get('redirect_uri')).toBe('https://brand.example.com/api/connect/callback')
    for (const id of [off, key, on]) await connect.removeConnection!(server, { actor: inhouse, accountId: id })
  })

  it('a key: refused off, refused once it has one, refused as an app; given where it waits for one (failures 1 to 4)', async () => {
    const off = await prepare('wkxkeyoff', KEY, false)
    const before = await view(off)
    expect(await giveKey(off)).toEqual(ACTOR)
    expect(await view(off)).toEqual(before)
    const on = await prepare('wkxkeyon', KEY, true)
    expect(await giveKey(on, admin, { kind: 'client', clientId: 'admin-app', clientSecret: 'admin-app-secret' })).toEqual(ACTOR)
    expect(await view(on)).toMatchObject({ state: 'waiting_key', generation: 1 })
    // The control: the same Admin's key, where it waits for one, is checked and saved: needs_review, a new generation.
    expect(await giveKey(on)).toEqual({ ok: true, value: { state: 'needs_review' } })
    const saved = await view(on)
    expect(saved).toMatchObject({ state: 'needs_review', generation: 2 })
    // It waits for no key now: a second Admin key is refused and changes nothing; the Inhouse team may still replace it.
    expect(await giveKey(on)).toEqual(ACTOR)
    expect(await view(on)).toEqual(saved)
    // A key connection waits for no sign-in, so a sign-in on it is refused too.
    expect(await start(on)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    for (const id of [off, on]) await connect.removeConnection!(server, { actor: inhouse, accountId: id })
  })

  it('every method the Inhouse team alone may call refuses an Admin, on a connection prepared for them (failure 3)', async () => {
    const on = await prepare('wkxother', KEY, true)
    const before = await view(on)
    const calls: [string, unknown][] = [
      ['detectConnection', { actor: admin, url: `${MODERN}/open/mcp` }],
      ['prepareConnection', { actor: admin, slug: 'wkxbyadmin', adminMaySignIn: true, binding: KEY }],
      ['updateConnection', { actor: admin, accountId: on, ifRev: before.policyRev, adminMaySignIn: false }],
      ['setTrusted', { actor: admin, accountId: on, trusted: true, ifRev: before.policyRev }],
      ['checkConnection', { actor: admin, accountId: on }],
      ['confirmConnectionTools', { actor: admin, accountId: on, generation: before.generation, ifRev: before.policyRev, tools: [{ name: 'tickets_search', defHash: 'a'.repeat(64), mode: 'read' }] }],
      ['removeConnection', { actor: admin, accountId: on }],
    ]
    for (const [method, req] of calls) expect(await connect[method]!(server, req), method).toEqual(ACTOR)
    expect(await view(on)).toEqual(before)
    await connect.removeConnection!(server, { actor: inhouse, accountId: on })
  })
})

// The round trip the API spec (e2e/api/connections-admin.spec.ts) drives, at the hub: the test-fakes hook's `authorize` op
// approves the authorize address at the fixture login server and answers the redirect, here replayed as the Admin.
describe('an Admin\'s sign-in round trip at the hub (the test-fakes `authorize` op)', () => {
  const REG_ONLY = { ...SIGNIN, destinations: {
    mcp: `${MODERN}/as/reg-only/mcp`,
    metadata: [`${MODERN}/.well-known/oauth-protected-resource/as/reg-only/mcp`, `${new URL(issuerOf('reg-only')).origin}/.well-known/oauth-authorization-server${new URL(issuerOf('reg-only')).pathname}`],
    issuer: issuerOf('reg-only'), authorize: `${endpointBaseOf('reg-only')}/authorize`, token: `${endpointBaseOf('reg-only')}/token`,
    registration: `${endpointBaseOf('reg-only')}/register`, revoke: `${endpointBaseOf('reg-only')}/revoke`,
  } }
  const approve = async (authorizeUrl: string) => {
    const r = (await connect.testFakes!(server, { op: 'authorize', url: authorizeUrl })) as HubResult<{ status: number; location: string | null }>
    if (!r.ok) throw new Error(JSON.stringify(r))
    return new URL(r.value.location!)
  }

  it('the Admin starts, the person approves, the Admin comes back: needs_review; another person or kind gets nothing', async () => {
    const id = await prepare('wkxtrip', REG_ONLY, true)
    const started = (await start(id)) as HubResult<{ authorizeUrl: string }>
    if (!started.ok) throw new Error(JSON.stringify(started))
    const back = await approve(started.value.authorizeUrl)
    expect(`${back.origin}${back.pathname}`).toBe('https://brand.example.com/api/connect/callback')
    const state = back.searchParams.get('state')!
    const code = back.searchParams.get('code')!
    const iss = back.searchParams.getAll('iss')
    // Another member of the same kind presents it first: refused, and the item is spent.
    expect(await connect.completeConnect!(server, { state, code, memberId: 'mem_test_m4x_other', actorKind: 'admin', iss })).toMatchObject({ ok: false })
    expect(await view(id)).toMatchObject({ state: 'waiting_signin', generation: 1 })
    // A fresh start, and the Admin who started finishes it.
    const again = (await start(id)) as HubResult<{ authorizeUrl: string }>
    if (!again.ok) throw new Error(JSON.stringify(again))
    const back2 = await approve(again.value.authorizeUrl)
    const done = await connect.completeConnect!(server, { state: back2.searchParams.get('state')!, code: back2.searchParams.get('code')!, memberId: admin.memberId, actorKind: 'admin', iss: back2.searchParams.getAll('iss') })
    expect(done, JSON.stringify(done)).toEqual({ ok: true, value: { accountId: id } })
    expect(await view(id)).toMatchObject({ state: 'needs_review', generation: 2 })
    // The hook takes only the fixture login hosts.
    expect(await connect.testFakes!(server, { op: 'authorize', url: `${MODERN}/open/mcp` })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await connect.testFakes!(server, { op: 'authorize', url: `http://${HOSTS.login}/reg-only/authorize` })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    await connect.removeConnection!(server, { actor: inhouse, accountId: id })
  })
})

