// A connection is prepared, listed and removed through the gateway, in workerd, with the
// real SignIn objects, the `__connections__` index and the test seam's fixture servers. Also: a list through
// connectionCall reaches the open fixture (the address check's test-build resolver takes a seam host), and a `run` scope
// is refused on every new method of ConnectGateway and ServerGateway through the Worker's exports. And an Admin, called
// straight through the exports, runs every step an Admin does (who may call is the product's access matrix), a
// sign-in and Slack's connect coming back to the brand's host.
import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { CallerScope, ConnectGateway, ConnectionView, HubResult } from '../index/contract'
import { endpointBaseOf, issuerOf } from '../../test/upstreams/mcp/as'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { connectSlackByAddress } from '../testing/slack-connection'
import { authorizeAt } from '../testing/fakes'
import { movedName } from '../signin/move'
import type { ConnectionRecord } from '../connections/record'
import { LIST_TTL } from '../connections/snapshot'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-r1' }
const run: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-r1' }
type Method = (scope: CallerScope, req?: unknown) => Promise<HubResult<unknown>>
const gateways = exports as unknown as Record<'ConnectGateway' | 'ServerGateway', Record<string, Method>>
const connect = gateways.ConnectGateway
const actor = { memberId: 'mem_test_r1' }
const OPEN = `https://${HOSTS.modern}/open/mcp`
const destinations = (mcp: string) => ({ mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null })
const binding = { transport: 'https', path: 'none', destinations: destinations(OPEN), settings: {} }
/** The SignIn object methods this file calls, typed plainly (the generated stub type is too deep to infer here). */
type ObjectStub = {
  connectionCall(accountId: string, req: unknown): Promise<unknown>
  setPaused(accountId: string, paused: boolean): Promise<unknown>
  indexList(): Promise<unknown>
}

describe('a connection is prepared, listed and removed through the gateway', () => {
  it('prepare, get, list, update, remove, then the list no longer holds it and the slug is prepared again past its tombstone', async () => {
    const prepared = await connect.prepareConnection!(server, { actor, slug: 'wkopen', binding })
    expect(prepared).toMatchObject({ ok: true, value: { accountId: 'mcp:wkopen', slug: 'wkopen', generation: 1, policyRev: 1, trusted: false, paused: false, state: 'needs_review', destinations: destinations(OPEN) } })
    expect(await connect.getConnection!(server, { actor: { memberId: 'mem_admin' }, accountId: 'mcp:wkopen' })).toEqual(prepared)
    const listed = await connect.listConnections!(server)
    expect(listed.ok && (listed.value as ConnectionView[]).map(c => c.accountId)).toContain('mcp:wkopen')
    expect(await connect.updateConnection!(server, { actor, accountId: 'mcp:wkopen', ifRev: 1, settings: { plain_tools: 'on' } })).toMatchObject({ ok: true, value: { policyRev: 2, settings: { plain_tools: 'on' } } })

    expect(await connect.removeConnection!(server, { actor, accountId: 'mcp:wkopen' })).toEqual({ ok: true, value: { revoked: true, generation: 2 } })
    const after = await connect.listConnections!(server)
    expect(after.ok && (after.value as ConnectionView[]).map(c => c.accountId)).not.toContain('mcp:wkopen')
    expect(await connect.getConnection!(server, { actor, accountId: 'mcp:wkopen' })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    // The status row says what the object holds.
    expect(await gateways.ServerGateway.status!(server, 'mcp:wkopen')).toMatchObject({ ok: true, value: { kind: 'mcp_runtime', state: 'disconnected' } })
    // Prepared again: a new connection past the tombstone, untrusted, with nothing of the removed one's.
    expect(await connect.prepareConnection!(server, { actor, slug: 'wkopen', binding })).toMatchObject({ ok: true, value: { accountId: 'mcp:wkopen', generation: 3, trusted: false, settings: {} } })
  })

  it('connectionCall lists the open fixture\'s tools from the wire, through the object', async () => {
    expect((await connect.prepareConnection!(server, { actor, slug: 'wklist', binding })).ok).toBe(true)
    const stub = env.SIGNIN.get(env.SIGNIN.idFromName(movedName('mcp:wklist'))) as unknown as ObjectStub
    const listed = (await stub.connectionCall('mcp:wklist', { kind: 'list' })) as { ok: boolean; value?: { kind: string; tools: { name: string }[] } }
    expect(listed.ok).toBe(true)
    expect(listed.value!.tools.map(t => t.name)).toContain('notes_search')
    // Paused: refused before anything is sent.
    await stub.setPaused('mcp:wklist', true)
    expect(await stub.connectionCall('mcp:wklist', { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    await connect.removeConnection!(server, { actor, accountId: 'mcp:wklist' })
  })

  it('an object answers only for its own account', async () => {
    const other = env.SIGNIN.get(env.SIGNIN.idFromName('mcp:wkowner')) as unknown as ObjectStub & { getConnection(a: string): Promise<unknown>; removeConnection(a: string): Promise<unknown> }
    expect(await other.getConnection('mcp:wkelse')).toMatchObject({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: accountId' } })
    expect(await other.removeConnection('mcp:wkelse')).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await other.connectionCall('mcp:wkelse', { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
  })

  it('connectionCall judges a caller\'s refreshed token as absent, never as proof of a list', async () => {
    const prepared = await connect.prepareConnection!(server, { actor, slug: 'wkfresh', binding })
    expect(prepared.ok).toBe(true)
    const accountId = 'mcp:wkfresh'
    const stubAt = env.SIGNIN.get(env.SIGNIN.idFromName(movedName(accountId)))
    const stub = stubAt as unknown as ObjectStub
    expect(await stub.connectionCall(accountId, { kind: 'list' })).toMatchObject({ ok: true })
    const tools = must<{ generation: number; policyRev: number; tools: { name: string; defHash: string; class: string }[] }>(await connect.listConnectionTools!(server, { actor, accountId }))
    const tool = tools.tools.find(t => t.name === 'notes_search')!
    expect(tool.class).toBe('read')
    expect(await connect.confirmConnectionTools!(server, { actor, accountId, generation: tools.generation, ifRev: tools.policyRev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
    // Move the stored list's fetch time into the past so a call treats the list as stale.
    await runInDurableObject(stubAt, (_instance, state) => {
      const r = state.storage.kv.get<ConnectionRecord>('record')!
      state.storage.kv.put('record', { ...r, list: { ...r.list!, fetchedAtMs: r.list!.fetchedAtMs - LIST_TTL.callFloorMs - 1 } })
    })
    const read = { kind: 'read', tool: tool.name, args: { query: 'fern' } }
    expect(await stub.connectionCall(accountId, { ...read, refreshed: { fetchedAtMs: 0, untilMs: Number.MAX_SAFE_INTEGER } })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(await stub.connectionCall(accountId, read)).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    await connect.removeConnection!(server, { actor, accountId })
  })

  it('only the index object answers the index methods', async () => {
    const other = env.SIGNIN.get(env.SIGNIN.idFromName('mcp:wkother')) as unknown as ObjectStub
    expect(await other.indexList()).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })
})

describe('a run scope is refused on every new method', () => {
  const ref = { actor, accountId: 'mcp:wkscope' }
  const CONNECT: Record<string, unknown> = {
    detectConnection: { actor, url: OPEN },
    prepareConnection: { actor, slug: 'wkscope', binding },
    getConnection: ref,
    updateConnection: { ...ref, ifRev: 1 },
    setTrusted: { ...ref, trusted: true, ifRev: 1 },
    startConnectionSignIn: ref,
    setConnectionCredential: { ...ref, credential: { kind: 'key', key: 'sk_test_canary' } },
    checkConnection: ref,
    listConnectionTools: ref,
    confirmConnectionTools: { ...ref, generation: 1, ifRev: 1, tools: [{ name: 'search', defHash: 'a'.repeat(64), mode: 'read' }] },
    applyConnectionDefaults: { ...ref, generation: 1, ifRev: 1, tools: [{ name: 'search', defHash: 'a'.repeat(64) }] },
    removeConnection: ref,
    listConnections: undefined,
    listWriteTools: undefined,
  }
  for (const [method, req] of Object.entries(CONNECT)) {
    it(`ConnectGateway.${method}`, async () => {
      expect(await connect[method]!(run, req)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    })
  }
  for (const method of ['reencryptConnections', 'teardownConnections']) {
    it(`ServerGateway.${method}`, async () => {
      expect(await gateways.ServerGateway[method]!(run)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    })
  }
  it('nothing was prepared by any of them', async () => {
    expect(await connect.getConnection!(server, ref)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })
})

const admin = { memberId: 'mem_test_r1_admin' }
const firstAdmin = actor
const BRAND_RETURN = 'https://brand.example.com/api/connect/callback'
/** The fixture's invented key (test/upstreams/mcp/helpdesk.ts), written out here. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
const KEY = {
  transport: 'https', path: 'key', settings: {}, key: { header: 'X-Api-Key', prefix: '' },
  destinations: { mcp: `https://${HOSTS.helpdesk}/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
}
const REG_ONLY = (() => {
  const iu = new URL(issuerOf('reg-only'))
  return {
    transport: 'https', path: 'signin', settings: {},
    destinations: {
      mcp: `https://${HOSTS.modern}/as/reg-only/mcp`,
      metadata: [`https://${HOSTS.modern}/.well-known/oauth-protected-resource/as/reg-only/mcp`, `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
      issuer: issuerOf('reg-only'), authorize: `${endpointBaseOf('reg-only')}/authorize`, token: `${endpointBaseOf('reg-only')}/token`,
      registration: `${endpointBaseOf('reg-only')}/register`, revoke: `${endpointBaseOf('reg-only')}/revoke`,
    },
  }
})()
const must = <T>(r: HubResult<unknown>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r.value as T
}

describe('an Admin runs every step, the product bypassed (who may call is the product\'s matrix)', () => {
  it('detect, prepare, give a key, check, read and confirm the tools, trust, change, pause and remove', async () => {
    expect(await connect.detectConnection!(server, { actor: admin, url: OPEN })).toMatchObject({ ok: true })
    const view = must<ConnectionView>(await connect.prepareConnection!(server, { actor: admin, slug: 'wkadmin', binding: KEY }))
    const id = view.accountId
    expect(view).toMatchObject({ accountId: 'mcp:wkadmin', state: 'waiting_key', generation: 1 })
    expect(await connect.setConnectionCredential!(server, { actor: admin, accountId: id, credential: { kind: 'key', key: HELPDESK_KEY } })).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect(must<{ listed: number }>(await connect.checkConnection!(server, { actor: admin, accountId: id })).listed).toBeGreaterThan(0)
    const tools = must<{ generation: number; policyRev: number; tools: { name: string; defHash: string; class: string }[] }>(await connect.listConnectionTools!(server, { actor: admin, accountId: id }))
    const confirmed = must<{ policyRev: number }>(await connect.confirmConnectionTools!(server, {
      actor: admin, accountId: id, generation: tools.generation, ifRev: tools.policyRev, tools: tools.tools.map(t => ({ name: t.name, defHash: t.defHash, mode: t.class === 'read' ? 'read' : 'write' })),
    }))
    const trusted = must<{ trusted: boolean; policyRev: number }>(await connect.setTrusted!(server, { actor: admin, accountId: id, trusted: true, ifRev: confirmed.policyRev }))
    expect(trusted.trusted).toBe(true)
    expect(await connect.updateConnection!(server, { actor: admin, accountId: id, ifRev: trusted.policyRev, settings: { plain_tools: 'on' } })).toMatchObject({ ok: true, value: { policyRev: trusted.policyRev + 1, trusted: true, state: 'live' } })
    expect(await (connect.setPaused as unknown as (s: CallerScope, a: string, p: boolean) => Promise<unknown>)(server, id, true)).toEqual({ ok: true, value: { paused: true } })
    expect(await connect.removeConnection!(server, { actor: admin, accountId: id })).toMatchObject({ ok: true })
    expect(await connect.getConnection!(server, { actor: admin, accountId: id })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })

  it('a hand-registered app given by an Admin is taken', async () => {
    const id = must<ConnectionView>(await connect.prepareConnection!(server, { actor: admin, slug: 'wkadminapp', binding: REG_ONLY })).accountId
    expect(await connect.setConnectionCredential!(server, { actor: admin, accountId: id, credential: { kind: 'client', clientId: 'admin-app', clientSecret: 'admin-app-secret' } })).toEqual({ ok: true, value: { state: 'waiting_signin' } })
    await connect.removeConnection!(server, { actor: admin, accountId: id })
  })

  // The round trip the API spec (e2e/api/connections.spec.ts) drives, at the hub: the test-fakes hook's `authorize` op
  // approves the authorize address at the fixture login server and answers the redirect, here replayed as the Admin.
  it('a sign-in: the Admin starts, approves and comes back on the brand\'s host: needs_review; another person gets nothing', async () => {
    const approve = async (authorizeUrl: string) => new URL(must<{ location: string }>(await connect.testFakes!(server, { op: 'authorize', url: authorizeUrl })).location)
    const id = must<ConnectionView>(await connect.prepareConnection!(server, { actor: admin, slug: 'wkadmintrip', binding: REG_ONLY })).accountId
    const back = await approve(must<{ authorizeUrl: string }>(await connect.startConnectionSignIn!(server, { actor: admin, accountId: id })).authorizeUrl)
    expect(`${back.origin}${back.pathname}`).toBe(BRAND_RETURN)
    // Another member presents it first: refused, and the item is spent.
    expect(await connect.completeConnect!(server, { state: back.searchParams.get('state')!, code: back.searchParams.get('code')!, memberId: 'mem_test_r1_other', iss: back.searchParams.getAll('iss') })).toMatchObject({ ok: false })
    const again = await approve(must<{ authorizeUrl: string }>(await connect.startConnectionSignIn!(server, { actor: admin, accountId: id })).authorizeUrl)
    const done = await connect.completeConnect!(server, { state: again.searchParams.get('state')!, code: again.searchParams.get('code')!, memberId: admin.memberId, iss: again.searchParams.getAll('iss') })
    expect(done, JSON.stringify(done)).toEqual({ ok: true, value: { accountId: id } })
    expect(await connect.getConnection!(server, { actor: admin, accountId: id })).toMatchObject({ ok: true, value: { state: 'needs_review', generation: 2 } })
    // The hook takes only the fixture login hosts.
    expect(await connect.testFakes!(server, { op: 'authorize', url: OPEN })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    await connect.removeConnection!(server, { actor: admin, accountId: id })
  })

  it('Slack: an Admin\'s sign-in comes back to the brand\'s host, and the Admin\'s return finishes it', async () => {
    const id = await connectSlackByAddress(connect as unknown as Required<ConnectGateway>, server, { memberId: admin.memberId })
    expect(await connect.getConnection!(server, { actor: admin, accountId: id })).toMatchObject({ ok: true, value: { state: 'live' } })
    // Another Admin's sign-in comes back to the same one address.
    const other = must<{ authorizeUrl: string }>(await connect.startConnectionSignIn!(server, { actor, accountId: id }))
    expect(new URL(other.authorizeUrl).searchParams.get('redirect_uri')).toBe(BRAND_RETURN)
    await connect.disconnect!(server, id)
  })
})

// A forged connection state names a connection the index doesn't list; it is refused before
// any connection object is addressed (the index is the one list of connections).
describe('a return naming a connection the index doesn\'t list is refused before its object', () => {
  it('state_invalid (complete) and no account (fail) for an unlisted slug; a listed connection\'s forged state still reaches its object', async () => {
    const forged = (id: string) => `${btoa(id).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.${'Q'.repeat(43)}`
    for (const who of [admin, firstAdmin]) {
      const back = { memberId: who.memberId, iss: null }
      expect(await connect.completeConnect!(server, { state: forged('mcp:wkxnobody'), code: 'c', ...back })).toEqual({ ok: false, error: { code: 'state_invalid', message: expect.any(String) } })
      expect(await connect.failConnect!(server, { state: forged('mcp:wkxnobody'), error: 'access_denied', ...back })).toEqual({ ok: true, value: { accountId: null } })
    }
    // That no object was addressed is oauth/routed.test.ts's (a spy on the objects; this file can't see a wake-up).
    // The control: a listed connection's (forged) state reaches its object, which refuses it there (state_invalid: no item).
    const id = must<ConnectionView>(await connect.prepareConnection!(server, { actor: firstAdmin, slug: 'wkxlisted', binding: REG_ONLY })).accountId
    expect(await connect.completeConnect!(server, { state: forged(id), code: 'c', memberId: admin.memberId, iss: null })).toMatchObject({ ok: false, error: { code: 'state_invalid' } })
    await connect.removeConnection!(server, { actor: firstAdmin, accountId: id })
  })
})

// The hook's `authorize` asks the singleton test-fakes object (where every connection's login
// server lives on a deployed test hub), never this isolate's own fixtures.
describe('the `authorize` op goes through the test-fakes object', () => {
  it('sends one GET with manual redirects to the stub, answers its redirect; refuses other hosts and http before the stub', async () => {
    const asked: Request[] = []
    const stub = { fetch: async (req: Request) => { asked.push(req); return new Response(null, { status: 302, headers: { Location: 'https://brand.example.com/api/connect/callback?code=a&state=b' } }) } }
    const url = `https://${HOSTS.login}/reg-only/authorize?client_id=x`
    expect(await authorizeAt(stub, url)).toEqual({ ok: true, value: { status: 302, location: 'https://brand.example.com/api/connect/callback?code=a&state=b' } })
    expect(asked.map(r => [r.method, r.url, r.redirect])).toEqual([['GET', url, 'manual']])
    for (const bad of [OPEN, `http://${HOSTS.login}/reg-only/authorize`]) expect(await authorizeAt(stub, bad)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(asked).toHaveLength(1)
  })
})

