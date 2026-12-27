// Routes 161 to 171, on the real migrations, with a fake ConnectGateway.
// Every expected value is written by hand. Ways they can fail, written down first:
//  1. a Member prepares, edits or removes a connection (the matrix refuses first; each handler again), or an Admin can't;
//  2. (retired: connecting by address has no build switch);
//  3. the copy, the hub call or the audit line don't follow each other: a line for a refused call, a second line for a
//     retried prepare, a stale `ifRev` that changes something, a remove of nothing that writes a line;
//  4. (retired: signin.test.ts covers route 165);
//  5. a hub refusal leaks its message, or reads as success.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { CallerScope, ConnectionView, HubResult, UpdateConnectionRequest } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { recordToolsLeftOut } from '../../db/tool-connections.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal } from '../../db/test-support.ts'
import { ConnectionDetailSchema } from '../../../shared/contract/connections.ts'
import type { ConnectionsGateway } from './kit.ts'
import { getConnection, prepareConnection, removeConnection, removeLeftConnections, updateConnection } from './registry.ts'
import { MEMBERS_APPROVE_SETTING } from '../../../shared/contract/settings-table.ts'
import { membersApproveMark } from '../../permissions/members-approve.ts'
import { argGuard } from '../../egress/arg-guard.ts'
import { removeMember } from '../members.ts'
import { recordingAgent } from '../../testing/brand-agent/recording-agent.ts'
import { taintStore } from '../../egress/taint.ts'
import { newActionId } from '../../outbox/sql.ts'
import { POLICY_REV } from '../../permissions/policy.ts'
import { insertGrant } from '../../permissions/test-support.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
let u = 0
const slug = () => `r${++u}${Math.random().toString(36).slice(2, 7)}`

const destinations = (s: string) => ({ mcp: `https://${s}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null })
const view = (s: string, over: Partial<ConnectionView> = {}): ConnectionView => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, destinations: destinations(s),
  era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null, owner: null, ...over,
})
const prepareBody = (s: string, over: Record<string, unknown> = {}) => ({
  slug: s, name: 'Help desk', about: 'Tickets and replies',
  binding: { transport: 'https', path: 'none', destinations: destinations(s), settings: {} }, ...over,
})

type Call = { method: string; scope: CallerScope; req: unknown }
/** A hub holding connections by account id, answering as the hub's gateway does for these four methods. */
function fakeHub(init: { refuse?: Partial<Record<keyof ConnectionsGateway, { code: string; message: string }>> } = {}) {
  const calls: Call[] = []
  const held = new Map<string, ConnectionView>()
  const refused = <T>(m: keyof ConnectionsGateway): HubResult<T> | null => {
    const e = init.refuse?.[m]
    return e ? ({ ok: false, error: e } as HubResult<T>) : null
  }
  const hub: ConnectionsGateway = {
    async prepareConnection(scope, req) {
      calls.push({ method: 'prepareConnection', scope, req })
      const r = refused<ConnectionView>('prepareConnection')
      if (r) return r
      const id = `mcp:${req.slug}`
      const v = held.get(id) ?? view(req.slug, req.personal ? { owner: req.actor.memberId } : {})
      held.set(id, v)
      return { ok: true, value: v }
    },
    async getConnection(scope, req) {
      calls.push({ method: 'getConnection', scope, req })
      const r = refused<ConnectionView>('getConnection')
      if (r) return r
      const v = held.get(req.accountId)
      // The hub's owner check: a personal connection is unknown to anyone but its owner.
      return v && (v.owner === null || v.owner === req.actor.memberId) ? { ok: true, value: v } : { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
    },
    async updateConnection(scope, req: UpdateConnectionRequest) {
      calls.push({ method: 'updateConnection', scope, req })
      const r = refused<ConnectionView>('updateConnection')
      if (r) return r
      const v = held.get(req.accountId)
      if (!v) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
      if (v.policyRev !== req.ifRev) return { ok: false, error: { code: 'connect_stale', message: 'stale: ifRev' } }
      const next = { ...v, ...(req.settings !== undefined ? { settings: req.settings } : {}) }
      const changed = JSON.stringify(next) !== JSON.stringify(v)
      const out = changed ? { ...next, policyRev: v.policyRev + 1 } : v
      held.set(req.accountId, out)
      return { ok: true, value: out }
    },
    async removeConnection(scope, req) {
      calls.push({ method: 'removeConnection', scope, req })
      const r = refused<{ revoked: boolean; generation: number }>('removeConnection')
      if (r) return r
      held.delete(req.accountId)
      return { ok: true, value: { revoked: true, generation: 2 } }
    },
    async listConnections(scope) {
      calls.push({ method: 'listConnections', scope, req: null })
      return { ok: true, value: [...held.values()].map(v => ({ ...v, tools: [] })) }
    },
  }
  return { hub, calls, held }
}

/** A principal's member id. */
const mid = (p: Principal): string => ('memberId' in p ? p.memberId : '')
let firstAdmin: Principal
let admin: Principal
let member: Principal
beforeAll(async () => {
  const s = `ih-${Math.random().toString(36).slice(2, 8)}`
  firstAdmin = personPrincipal(await person(stores, { email: `${s}@example.test`, subject: s, role: 'admin' }), 'admin')
  const k = Math.random().toString(36).slice(2, 8)
  admin = personPrincipal(await person(stores, { email: `a-${k}@example.test`, subject: `a-${k}`, role: 'admin' }), 'admin')
  member = personPrincipal(await person(stores, { email: `m-${k}@example.test`, subject: `m-${k}`, role: 'member' }), 'member')
})

const noBrandAgent = { getByName: () => ({ actionChanged: async () => {} }) }
const call = (hub: ConnectionsGateway, p: Principal, init: { method: string; path: string; body?: unknown; params?: Record<string, string> }, env: Record<string, unknown> = {}) => {
  const { c } = ctx(stores, p, { ...init, nowMs: T })
  return { ...c, env: { HUB_CONNECT: hub, BRAND_AGENT: noBrandAgent, ...env } } as unknown as Parameters<typeof removeConnection>[0]
}
const json = async (r: Response) => (await r.json()) as Record<string, any>
const linesFor = async (since: number, id: string) => (await linesSince(db, since)).filter(l => l.target_id === id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])
const row = async (id: string) => db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(id).first<Record<string, unknown>>()

describe('a Member never prepares, edits or removes; an Admin does (failure 1)', () => {
  const writes = [
    ['POST', '/api/tools/connections'], ['PUT', '/api/tools/connections/:id'], ['DELETE', '/api/tools/connections/:id'],
  ] as const
  it('the matrix refuses a Member first and lets an Admin through', () => {
    for (const [method, pattern] of writes) {
      const r = accessMatrix.find(x => x.method === method && x.pattern === pattern)!
      expect(checkAccess(member, r, undefined, T), `${method} ${pattern}`).toEqual({ refused: 'forbidden' })
      expect(checkAccess(admin, r, undefined, T), `${method} ${pattern}`).toEqual({ ok: true })
      expect(checkAccess(firstAdmin, r, undefined, T), `${method} ${pattern}`).toEqual({ ok: true })
    }
  })
  it('and each handler refuses a Member again: 403, no hub call, nothing written', async () => {
    const f = fakeHub()
    const s = slug()
    f.held.set(`mcp:${s}`, view(s))
    const since = await lastLineId(db)
    for (const p of [member]) {
      const responses = [
        await prepareConnection(call(f.hub, p, { method: 'POST', path: '/api/tools/connections', body: prepareBody(slug()) })),
        await updateConnection(call(f.hub, p, { method: 'PUT', path: `/api/tools/connections/mcp:${s}`, params: { id: `mcp:${s}` }, body: { ifRev: 1, name: 'Mine now' } })),
        await removeConnection(call(f.hub, p, { method: 'DELETE', path: `/api/tools/connections/mcp:${s}`, params: { id: `mcp:${s}` } })),
      ]
      for (const r of responses) {
        expect(r.status).toBe(403)
        expect(await json(r)).toEqual({ error: { code: 'forbidden' } })
      }
    }
    expect(f.calls).toEqual([])
    expect(await linesSince(db, since)).toEqual([])
    expect(await row(`mcp:${s}`)).toBeNull()
  })
  it('an Admin prepares, renames and removes one: the hub is told an Admin acts, and each line names them', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const since = await lastLineId(db)
    expect((await prepareConnection(call(f.hub, admin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect((await updateConnection(call(f.hub, admin, { method: 'PUT', path: '', params: { id }, body: { ifRev: 1, name: 'Desk', settings: { region: 'eu' } } }))).status).toBe(200)
    expect((await removeConnection(call(f.hub, admin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)
    const actor = { memberId: mid(admin) }
    expect(f.calls.map(c => [c.method, (c.req as { actor: unknown }).actor])).toEqual([
      ['prepareConnection', actor], ['getConnection', actor], ['updateConnection', actor], ['getConnection', actor], ['removeConnection', actor],
    ])
    expect((await linesFor(since, id)).map(([action, who]) => [action, who])).toEqual([
      ['connection.prepared', mid(admin)], ['connection.changed', mid(admin)], ['connection.removed', mid(admin)],
    ])
    expect(await row(id)).toMatchObject({ name: 'Desk', admin_may_sign_in: 0 })
  })
  it('a Member can\'t read one; an Admin reads it', async () => {
    const f = fakeHub()
    const s = slug()
    f.held.set(`mcp:${s}`, view(s))
    const r162 = accessMatrix.find(x => x.method === 'GET' && x.pattern === '/api/tools/connections/:id')!
    expect(checkAccess(member, r162, undefined, T)).toEqual({ refused: 'forbidden' })
    expect((await getConnection(call(f.hub, member, { method: 'GET', path: '', params: { id: `mcp:${s}` } }))).status).toBe(403)
    const read = await getConnection(call(f.hub, admin, { method: 'GET', path: '', params: { id: `mcp:${s}` } }))
    expect(read.status).toBe(200)
    expect(f.calls.map(c => [c.method, (c.req as { actor: unknown }).actor])).toEqual([['getConnection', { memberId: mid(admin) }]])
  })
})

describe('the routes (failure 3)', () => {
  it('161: the hub prepares (the Admin as actor, the binding as typed), then the copy and one line; 201 with the detail', async () => {
    const f = fakeHub()
    const s = slug()
    const since = await lastLineId(db)
    const r = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(r.status).toBe(201)
    const body = await json(r)
    expect(ConnectionDetailSchema.parse(body)).toEqual({
      id: `mcp:${s}`, slug: s, name: 'Help desk', about: 'Tickets and replies', generation: 1, rev: 1, transport: 'https', path: 'none', connector: null,
      destinations: destinations(s), era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null,
    })
    expect(f.calls).toEqual([{
      method: 'prepareConnection', scope: { kind: 'server', job: 'tool_connections.prepare', requestId: expect.any(String) },
      req: { actor: { memberId: mid(firstAdmin) }, slug: s, binding: prepareBody(s).binding },
    }])
    expect(await linesFor(since, `mcp:${s}`)).toEqual([['connection.prepared', mid(firstAdmin), { accountId: `mcp:${s}`, transport: 'https', path: 'none', generation: 1 }]])
    expect(await row(`mcp:${s}`)).toMatchObject({ name: 'Help desk', about: 'Tickets and replies', admin_may_sign_in: 0, prepared_generation: 1, removed: null })

    // A retry (the hub answers its same record again): 201 again, no second line.
    const again = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(again.status).toBe(201)
    expect(await linesFor(since, `mcp:${s}`)).toHaveLength(1)
  })

  it('161: "Only me" asks the hub for the Admin\'s own connection, and the detail says it is theirs; "Everyone" sends no flag', async () => {
    const f = fakeHub()
    const mine = slug()
    const r = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(mine, { personal: true }) }))
    expect(r.status).toBe(201)
    expect(ConnectionDetailSchema.parse(await json(r)).personal).toBe(true)
    const team = slug()
    const t = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(team, { personal: false }) }))
    expect(ConnectionDetailSchema.parse(await json(t)).personal).toBeUndefined()
    expect(f.calls.map(c => c.req)).toEqual([
      { actor: { memberId: mid(firstAdmin) }, slug: mine, binding: prepareBody(mine).binding, personal: true },
      { actor: { memberId: mid(firstAdmin) }, slug: team, binding: prepareBody(team).binding },
    ])
  })

  it('161: new sign-in details for a connection carry the generation the Admin reviewed to the hub; a malformed one is 400 before it', async () => {
    const f = fakeHub()
    const s = slug()
    const r = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s, { rebind: { generation: 4 } }) }))
    expect(r.status).toBe(201)
    expect(f.calls.map(c => c.req)).toEqual([{ actor: { memberId: mid(firstAdmin) }, slug: s, binding: prepareBody(s).binding, rebind: { generation: 4 } }])
    for (const rebind of [{ generation: -1 }, { generation: 1.5 }, { generation: 1, extra: true }, {}]) {
      expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(slug(), { rebind }) }))).status, JSON.stringify(rebind)).toBe(400)
    }
    expect(f.calls).toHaveLength(1)
  })

  it('161: a body off the schema is 400 before the hub; a hub refusal is answered by its code and a listed reason, nothing written', async () => {
    const since = await lastLineId(db)
    const f = fakeHub()
    for (const body of [{}, prepareBody('shopify'), prepareBody(slug(), { name: '<b>x</b>' }), { ...prepareBody(slug()), extra: 1 }]) {
      const r = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body }))
      expect(r.status).toBe(400)
    }
    expect(f.calls).toEqual([])
    const cases: [string, string, number, Record<string, unknown>][] = [
      // A malformed request stays a bare `invalid`; each refusal a person can act on carries its listed reason.
      ['invalid_args', 'invalid arguments: req', 400, { code: 'invalid' }],
      ['invalid_args', 'invalid arguments: destination_private', 400, { code: 'invalid', reason: 'metadata_address_refused' }],
      ['invalid_args', 'invalid arguments: destination_secret_query', 400, { code: 'invalid', reason: 'address_secret_query' }],
      ['invalid_args', 'invalid arguments: connections_cap', 400, { code: 'invalid', reason: 'connections_cap' }],
      ['invalid_args', 'invalid arguments: exists', 400, { code: 'invalid', reason: 'slug_taken' }],
      ['invalid_args', 'invalid arguments: slug', 400, { code: 'invalid', reason: 'slug_reserved' }],
      ['invalid_args', 'invalid arguments: key', 400, { code: 'invalid', reason: 'key_place_missing' }],
      ['invalid_args', 'invalid arguments: slug_removed', 400, { code: 'invalid' }],
      ['invalid_args', 'invalid arguments: destination_shared', 400, { code: 'invalid', reason: 'metadata_address_refused' }],
      ['invalid_args', 'invalid arguments: destination_address', 400, { code: 'invalid', reason: 'metadata_address_refused' }],
      ['not_built', 'not built yet: connector', 503, { code: 'unavailable', reason: 'not_built' }],
      ['connect_stale', 'stale: generation', 409, { code: 'conflict' }],
      ['upstream_unavailable', 'x', 503, { code: 'unavailable', reason: 'unreachable' }],
      ['internal', 'secret detail', 500, { code: 'unknown' }],
    ]
    for (const [code, message, status, error] of cases) {
      const s = slug()
      const r = await prepareConnection(call(fakeHub({ refuse: { prepareConnection: { code, message } } }).hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
      expect(r.status, code).toBe(status)
      expect(await json(r), message).toEqual({ error })
      expect(await row(`mcp:${s}`)).toBeNull()
    }
    expect(await linesSince(db, since)).toEqual([])
  })

  it('161: a sign-in binding whose token and revoke share one address goes to the hub as typed and answers 201; the hub refusing an address answers 400 with its reason', async () => {
    // The hub's rule itself (token and revoke may share; nothing else may) is hub/connections/destinations.test.ts's and,
    // through the hub's own route, hub/oauth/flow-catalog.test.ts's; here the route neither refuses nor changes the pair.
    const login = (s: string) => `https://${s}.example.com`
    const signin = (s: string) => ({
      transport: 'https', path: 'signin', settings: {},
      destinations: { ...destinations(s), issuer: login(s), authorize: `${login(s)}/authorize`, token: `${login(s)}/token`, registration: `${login(s)}/register`, revoke: `${login(s)}/token` },
    })
    const f = fakeHub()
    const shared = slug()
    const r = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(shared, { binding: signin(shared) }) }))
    expect(r.status).toBe(201)
    expect(f.calls.map(c => c.req)).toEqual([{ actor: { memberId: mid(firstAdmin) }, slug: shared, binding: signin(shared) }])
    const refused = slug()
    const t = await prepareConnection(call(fakeHub({ refuse: { prepareConnection: { code: 'invalid_args', message: 'invalid arguments: destination_shared' } } }).hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(refused, { binding: signin(refused) }) }))
    expect(t.status).toBe(400)
    expect(await json(t)).toEqual({ error: { code: 'invalid', reason: 'metadata_address_refused' } })
    expect(await row(`mcp:${refused}`)).toBeNull()
  })

  it('162: the hub\'s word with the copy\'s text; the slug and an empty about line without a copy; 404 for nothing', async () => {
    const f = fakeHub()
    const s = slug()
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    f.held.set(`mcp:${s}`, view(s, { state: 'live', policyRev: 3, trusted: true }))
    const read = await json(await getConnection(call(f.hub, firstAdmin, { method: 'GET', path: '', params: { id: `mcp:${s}` } })))
    expect(read).toMatchObject({ id: `mcp:${s}`, name: 'Help desk', about: 'Tickets and replies', state: 'live', rev: 3, trusted: true })
    const bare = slug()
    f.held.set(`mcp:${bare}`, view(bare))
    expect(await json(await getConnection(call(f.hub, firstAdmin, { method: 'GET', path: '', params: { id: `mcp:${bare}` } })))).toMatchObject({ name: bare, about: '' })
    for (const id of ['mcp:nobodyhere', 'slack:workspace', 'mcp:Bad', 'mcp:shopify:x']) {
      const r = await getConnection(call(f.hub, firstAdmin, { method: 'GET', path: '', params: { id } }))
      expect(r.status, id).toBe(404)
    }
  })

  it('162: when its login began and the hand-registered app\'s client ID, as the hub says; neither when the hub holds none', async () => {
    const f = fakeHub()
    const s = slug()
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    f.held.set(`mcp:${s}`, view(s, { state: 'live', path: 'signin', signedInAtMs: T - 86_400_000, clientId: 'Iv23liQ8nR2xKp7vT4mZ', clientSource: 'app' }))
    const read = await getConnection(call(f.hub, firstAdmin, { method: 'GET', path: '', params: { id: `mcp:${s}` } }))
    const body = await json(read)
    expect(body).toMatchObject({ signedInAt: { ms: T - 86_400_000, iso: new Date(T - 86_400_000).toISOString() }, clientId: 'Iv23liQ8nR2xKp7vT4mZ', clientSource: 'app' })
    expect(ConnectionDetailSchema.safeParse(body).success).toBe(true)
    for (const none of [{}, { signedInAtMs: null, clientId: null, clientSource: null }]) {
      f.held.set(`mcp:${s}`, view(s, { state: 'waiting_signin', path: 'signin', ...none }))
      const bare = await json(await getConnection(call(f.hub, firstAdmin, { method: 'GET', path: '', params: { id: `mcp:${s}` } })))
      expect(bare).not.toHaveProperty('signedInAt')
      expect(bare).not.toHaveProperty('clientId')
      expect(bare).not.toHaveProperty('clientSource')
    }
  })

  it('163: the text in D1, the settings through the hub at `ifRev`; one line naming what changed; a stale ifRev changes nothing', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const since = await lastLineId(db)
    const put = (body: unknown) => updateConnection(call(f.hub, firstAdmin, { method: 'PUT', path: '', params: { id }, body }))

    // The name alone: checked against the hub's revision, the hub isn't asked to change anything.
    const named = await put({ ifRev: 1, name: 'Desk' })
    expect(named.status).toBe(200)
    expect(await json(named)).toMatchObject({ name: 'Desk', about: 'Tickets and replies', rev: 1 })
    expect(f.calls.filter(c => c.method === 'updateConnection')).toEqual([])
    // The settings: through the hub, which bumps the revision.
    const right = await put({ ifRev: 1, settings: { region: 'eu' }, about: 'Tickets and replies' })
    expect(await json(right)).toMatchObject({ settings: { region: 'eu' }, rev: 2 })
    expect(f.calls.filter(c => c.method === 'updateConnection').map(c => c.req)).toEqual([
      { actor: { memberId: mid(firstAdmin) }, accountId: id, ifRev: 1, settings: { region: 'eu' } },
    ])
    // Nothing that differs: no line.
    expect((await put({ ifRev: 2, name: 'Desk' })).status).toBe(200)
    // A stale ifRev: 409 with the current connection, nothing changed.
    const stale = await put({ ifRev: 1, name: 'Late' })
    expect(stale.status).toBe(409)
    expect((await json(stale)).error).toMatchObject({ code: 'conflict', current: { name: 'Desk', rev: 2 } })
    expect(await linesFor(since, id)).toEqual([
      ['connection.changed', mid(firstAdmin), { accountId: id, changed: ['name'] }],
      ['connection.changed', mid(firstAdmin), { accountId: id, changed: ['settings'] }],
    ])
    expect(await row(id)).toMatchObject({ name: 'Desk', about: 'Tickets and replies', admin_may_sign_in: 0, policy_rev: 2 })
    // An empty or unknown body, or a connection nobody has.
    expect((await put({})).status).toBe(400)
    expect((await put({ ifRev: 2, trusted: true })).status).toBe(400)
    expect((await updateConnection(call(f.hub, firstAdmin, { method: 'PUT', path: '', params: { id: 'mcp:nobodyhere' }, body: { ifRev: 1, name: 'x' } }))).status).toBe(404)
  })

  it('163: the hub refusing a stale revision between the read and the change answers 409, nothing written', async () => {
    const f = fakeHub()
    const s = slug()
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const since = await lastLineId(db)
    const racing: ConnectionsGateway = { ...f.hub, updateConnection: async () => ({ ok: false, error: { code: 'connect_stale', message: 'stale: ifRev' } }) }
    const r = await updateConnection(call(racing, firstAdmin, { method: 'PUT', path: '', params: { id: `mcp:${s}` }, body: { ifRev: 1, settings: { region: 'eu' }, name: 'Lost' } }))
    expect(r.status).toBe(409)
    expect(await linesSince(db, since)).toEqual([])
    expect(await row(`mcp:${s}`)).toMatchObject({ name: 'Help desk' })
  })

  it('171: the hub removes it, the copy keeps a tombstone and one line; then 404; nothing held anywhere is 404 with nothing written', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const since = await lastLineId(db)
    const del = () => removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))
    const r = await del()
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ revoked: true })
    expect(await row(id)).toMatchObject({ removed: 'removed', removed_at_ms: T })
    expect(await linesFor(since, id)).toEqual([['connection.removed', mid(firstAdmin), { accountId: id, revoked: true }]])
    expect((await del()).status).toBe(404)
    expect((await getConnection(call(f.hub, firstAdmin, { method: 'GET', path: '', params: { id } }))).status).toBe(404)
    // A connection the hub and the copy never held: the hub's remove still runs (a lost record's index entry goes), 404.
    const before = f.calls.length
    const none = await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id: 'mcp:nobodyhere' } }))
    expect(none.status).toBe(404)
    expect(f.calls.slice(before).map(c => c.method)).toEqual(['getConnection', 'removeConnection'])
    expect(await linesFor(since, 'mcp:nobodyhere')).toEqual([])
    expect(await linesFor(since, id)).toHaveLength(1)
  })

  it('171: a remove whose copy write failed is finished by a retry (the hub no longer holds it, the copy does)', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    // The hub removed it; the copy's write never landed.
    f.held.delete(id)
    const since = await lastLineId(db)
    const r = await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))
    expect(r.status).toBe(200)
    expect(await row(id)).toMatchObject({ removed: 'removed' })
    expect(await linesFor(since, id)).toHaveLength(1)
  })
})

describe('a name used again inherits nothing of the removed connection', () => {
  /** Writes "Members can use changes" as `ids`, at the revision it holds now. */
  const mark = async (ids: string[]) => {
    const now = (await stores.settings.list('brand', 'brand')).find(r => r.key === MEMBERS_APPROVE_SETTING)
    const done = await stores.settings.write({ owner: 'brand', scope: 'brand', key: MEMBERS_APPROVE_SETTING, value: ids.join('\n'), ifRev: now?.rev ?? 0 }, { actorId: mid(firstAdmin), requestId: `req-${slug()}`, nowMs: T })
    expect('ok' in done, JSON.stringify(done)).toBe(true)
  }

  it('171 takes the connection out of "Members can use changes" (its line written), leaving the others marked', async () => {
    const f = fakeHub()
    const [s, keep] = [slug(), slug()]
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    await mark([`mcp:${keep}`, id])
    const since = await lastLineId(db)
    expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)
    expect((await membersApproveMark(db))?.tools).toEqual([`mcp:${keep}`])
    expect((await linesSince(db, since)).filter(l => l.action === 'setting.changed').map(l => JSON.parse(l.args_json).key)).toEqual([MEMBERS_APPROVE_SETTING])
    // The same name prepared again (another server) is not marked: a Member's write to it is the admins' card.
    expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect((await membersApproveMark(db))?.tools).toEqual([`mcp:${keep}`])
    await mark([])
  })

  it('171 clears "Too many tools": a list kept from before the remove can\'t mark the tombstone, and the name added again starts unmarked', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    await recordToolsLeftOut(db, new Map([[id, true]]))
    expect(await row(id)).toMatchObject({ tools_left_out: 1 })
    expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)
    expect(await row(id)).toMatchObject({ removed: 'removed', tools_left_out: 0 })
    // A turn's kept list (it outlives the remove by up to 5 minutes) overflows again: the removed row takes no mark.
    await recordToolsLeftOut(db, new Map([[id, true]]))
    expect(await row(id)).toMatchObject({ tools_left_out: 0 })
    expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect(await row(id)).toMatchObject({ tools_left_out: 0 })
  })

  /** One action on `accountId` in `state`, written directly; an approved one holds a use at its approved revision. */
  const card = async (accountId: string, state: 'waiting' | 'approved' | 'sending'): Promise<string> => {
    const id = newActionId()
    const approvedRev = state === 'waiting' ? null : 2
    await db.prepare(
      `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
         policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, approved_rev, attempt, expires_at_ms,
         created_at_ms, updated_at_ms)
       VALUES (?, 2, ?, 'ask', 'chat', 'tool', ?, ?, 'c_removed_tool', ?, 1, 'mcp.tool.call', ?, '{}', '', '{}', ?, 1, 1, '{}', ?, 0, ?, ?, ?)`,
    ).bind(id, state, mid(firstAdmin), mid(firstAdmin), accountId, POLICY_REV, `h_${id}`, approvedRev, T + 86_400_000, T, T).run()
    if (approvedRev !== null) {
      await db.prepare("INSERT INTO permission_uses (id, action_id, action_rev, grant_id, day, units, at_ms) VALUES (?, ?, ?, 'switch', '2027-01-15', 1, ?)")
        .bind(`${id}#${approvedRev}`, id, approvedRev, T).run()
    }
    return id
  }
  const cardNow = (id: string) => db.prepare('SELECT state, lapsed_reason FROM outbox_actions WHERE id = ?').bind(id).first()
  const useLeft = async (id: string) => (await db.prepare('SELECT released_at_ms FROM permission_uses WHERE action_id = ?').bind(id).first<{ released_at_ms: number | null }>())?.released_at_ms === null
  const lifecycleRow = (id: string) => db.prepare('SELECT * FROM connector_accounts WHERE account_id = ?').bind(id).first()

  it('171 ends its cards and its disconnect: waiting and approved withdrawn (the use given back), sending left; the name added again starts with none', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    // An earlier disconnect left its lifecycle row (who and when).
    await stores.connectors.recordDisconnect(id, 'mcp', { action: 'tools.disconnect', accountId: id, revoked: true }, { actorId: mid(firstAdmin), requestId: `req-${slug()}`, nowMs: T - 1_000 })
    expect(await lifecycleRow(id)).toMatchObject({ last_state: 'disconnected', disconnected_by: mid(firstAdmin) })
    const [waiting, approved, sending, elsewhere] = [await card(id, 'waiting'), await card(id, 'approved'), await card(id, 'sending'), await card(`mcp:${slug()}`, 'waiting')]
    const since = await lastLineId(db)
    expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)

    expect(await cardNow(waiting)).toEqual({ state: 'withdrawn', lapsed_reason: 'account_changed' })
    expect(await cardNow(approved)).toEqual({ state: 'withdrawn', lapsed_reason: 'account_changed' })
    expect(await useLeft(approved)).toBe(false)
    // In flight: the hub stops it at its next check (the tombstone moved the generation), so D1 leaves it be.
    expect(await cardNow(sending)).toEqual({ state: 'sending', lapsed_reason: null })
    expect(await useLeft(sending)).toBe(true)
    expect(await cardNow(elsewhere)).toEqual({ state: 'waiting', lapsed_reason: null })
    const lapsed = (await linesSince(db, since)).filter(l => l.action === 'action.lapsed').map(l => [l.target_id, JSON.parse(l.args_json)])
    expect(lapsed).toEqual(expect.arrayContaining([
      [waiting, { actionId: waiting, reason: 'account_changed', released: false }],
      [approved, { actionId: approved, reason: 'account_changed', released: true }],
    ]))
    expect(lapsed).toHaveLength(2)
    expect(await lifecycleRow(id)).toBeNull()

    // The same name added again: a new connection with no card, no disconnect and no connect date of the old one.
    expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect(await lifecycleRow(id)).toBeNull()
    expect((await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE account_id = ? AND state IN ('waiting', 'approved')").bind(id).first<{ n: number }>())?.n).toBe(0)
  })

  it('171 nudges BrandAgent for each withdrawn card so its waiting notice settles without the sweep', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const [waiting, approved, sending, elsewhere] = [await card(id, 'waiting'), await card(id, 'approved'), await card(id, 'sending'), await card(`mcp:${slug()}`, 'waiting')]
    const changed: string[] = []
    const brandAgent = { getByName: () => ({ actionChanged: async (actionId: string) => { changed.push(actionId) } }) }
    expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }, { BRAND_AGENT: brandAgent }))).status).toBe(200)
    expect(changed.sort()).toEqual([waiting, approved].sort())
    expect(await cardNow(sending)).toEqual({ state: 'sending', lapsed_reason: null })
    expect(await cardNow(elsewhere)).toEqual({ state: 'waiting', lapsed_reason: null })
  })

  it('171 of a Slack connection revokes its channel grants, with their lines, as a disconnect does', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    await stores.connectors.connectEnded(id, 'slack', 'ok', 'connected', { actorId: mid(firstAdmin), requestId: `req-${slug()}`, nowMs: T - 2_000 })
    const grant = (holder: string, accountId: string) => ({
      id: `g_${slug()}`, holder, accountId, accountGen: T - 2_000, operation: 'slack.channel.post' as const, scopeKey: 'channelId=C0REMOVE01',
      perDay: 10, policyRev: POLICY_REV, grantedRole: 'admin' as const, ceilingRev: 1, revokedAtMs: null,
    })
    const [member, brand, elsewhere] = [grant(`member:${mid(firstAdmin)}`, id), grant('brand', id), grant('brand', `mcp:${slug()}`)]
    for (const g of [member, brand, elsewhere]) await insertGrant(db, g)
    const since = await lastLineId(db)
    expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)

    const revoked = (g: { id: string }) => db.prepare('SELECT revoked_at_ms, revoke_reason FROM permission_grants WHERE id = ?').bind(g.id).first()
    expect(await revoked(member)).toEqual({ revoked_at_ms: T, revoke_reason: 'account_disconnected' })
    expect(await revoked(brand)).toEqual({ revoked_at_ms: T, revoke_reason: 'account_disconnected' })
    expect(await revoked(elsewhere)).toEqual({ revoked_at_ms: null, revoke_reason: null })
    const lines = (await linesSince(db, since)).filter(l => l.action === 'permission.revoked').map(l => l.target_id)
    expect(lines.sort()).toEqual([member.id, brand.id].sort())
  })

  it('161 of a name still marked (a remove whose unmark never landed) takes the mark off first; a rebind keeps it', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await mark([id])
    expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect(await membersApproveMark(db)).toBeNull()
    await mark([id])
    const rebind = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s, { rebind: { generation: 1 } }) }))
    expect(rebind.status).toBe(201)
    expect((await membersApproveMark(db))?.tools).toEqual([id])
    await mark([])
  })

  it('161 the hub refuses (the name taken), or a retry of the live one\'s own prepare, leaves its mark alone: no line, no card moved', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    await mark([id])
    const since = await lastLineId(db)
    const taken = fakeHub({ refuse: { prepareConnection: { code: 'invalid_args', message: 'invalid arguments: exists' } } })
    const refused = await prepareConnection(call(taken.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(refused.status).toBe(400)
    expect(await json(refused)).toMatchObject({ error: { code: 'invalid', reason: 'slug_taken' } })
    expect((await membersApproveMark(db))?.tools).toEqual([id])
    // The same prepare again: the hub answers the live record (its generation), and the mark stays.
    expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect((await membersApproveMark(db))?.tools).toEqual([id])
    expect((await linesSince(db, since)).filter(l => l.action === 'setting.changed')).toEqual([])
    await mark([])
  })

  it('171 whose unmark loses three times answers 409, an Admin demoted meanwhile 403: the copy stays live, and a retry finishes both', async () => {
    for (const [answer, status] of [[{ conflict: { key: MEMBERS_APPROVE_SETTING, value: null, rev: 0, updatedAt: null, updatedBy: null } }, 409], [{ refused: 'not_admin' }, 403]] as const) {
      const f = fakeHub()
      const s = slug()
      const id = `mcp:${s}`
      await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
      await mark([id])
      const losing = call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }) as unknown as { stores: typeof stores }
      const r = await removeConnection({ ...losing, stores: { ...losing.stores, settings: { ...losing.stores.settings, write: async () => answer } } } as unknown as Parameters<typeof removeConnection>[0])
      expect(r.status).toBe(status)
      expect(f.held.has(id)).toBe(false)
      expect(await row(id)).toMatchObject({ removed: null })
      expect((await membersApproveMark(db))?.tools).toEqual([id])
      expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)
      expect(await row(id)).toMatchObject({ removed: 'removed' })
      expect(await membersApproveMark(db)).toBeNull()
    }
  })

  it('161 of a newer generation over a live copy row (a remove nobody retried) takes the mark and the old server\'s tokens', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const taint = taintStore(db, 'registry-test-hash-key-0123456789', () => T, { log: () => {} })
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const data = { email: `owner-${s}@example.com`, order: '558833229911' }
    await taint.capture(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }), { route: 'hub', tool: `${s}_list`, accountId: id })
    const send = () => argGuard({ accountId: id, trust: 'untrusted', args: data }, taint)
    expect(await send()).toEqual({ ok: true })
    await mark([id])
    // The hub removed it and prepares the name afresh (generation 3); the copy never heard of the remove.
    f.held.set(id, view(s, { generation: 3 }))
    expect((await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect(await membersApproveMark(db)).toBeNull()
    expect(await send()).toEqual({ ok: false, reason: 'leak', code: 'leak' })
  })

  it('171 drops the connection\'s own tokens: the same name prepared again can\'t take the old server\'s data as its own', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const taint = taintStore(db, 'registry-test-hash-key-0123456789', () => T, { log: () => {} })
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const data = { email: `owner-${s}@example.com`, order: '558833221144' }
    await taint.capture(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }), { route: 'hub', tool: `${s}_list`, accountId: id })
    const send = () => argGuard({ accountId: id, trust: 'untrusted', args: data }, taint)
    expect(await send()).toEqual({ ok: true })
    expect((await removeConnection(call(f.hub, firstAdmin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)
    await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(await send()).toEqual({ ok: false, reason: 'leak', code: 'leak' })
  })
})

describe('the routes stamp their rows with the clock after the hub answered (#788)', () => {
  it('route 161\'s row: its synced_at_ms is the time the hub answered, not the request\'s start', async () => {
    const s = slug()
    const f = fakeHub()
    const prepare = f.hub.prepareConnection.bind(f.hub)
    let answeredAt = 0
    f.hub.prepareConnection = async (scope, req) => {
      const r = await prepare(scope, req)
      answeredAt = T + 60_000
      vi.spyOn(Date, 'now').mockReturnValue(answeredAt)
      return r
    }
    try {
      const r = await prepareConnection(call(f.hub, firstAdmin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
      expect(r.status).toBe(201)
    } finally {
      vi.restoreAllMocks()
    }
    expect(await row(`mcp:${s}`)).toMatchObject({ synced_at_ms: answeredAt })
  })
})


describe('routes 161 and 163 copy the hub\'s owner and mark it known (the prompt names a connection by it)', () => {
  const POST = { method: 'POST', path: '/api/tools/connections' }
  it('161: a personal connection is stored with its owner, an everyone\'s one with none, both known', async () => {
    const f = fakeHub()
    const mine = slug()
    const team = slug()
    expect((await prepareConnection(call(f.hub, firstAdmin, { ...POST, body: prepareBody(mine, { personal: true }) }))).status).toBe(201)
    expect((await prepareConnection(call(f.hub, firstAdmin, { ...POST, body: prepareBody(team) }))).status).toBe(201)
    expect(await row(`mcp:${mine}`)).toMatchObject({ owner: mid(firstAdmin), owner_known: 1 })
    expect(await row(`mcp:${team}`)).toMatchObject({ owner: null, owner_known: 1 })
  })

  it('163: a row the copy hadn\'t been told about is filled from the hub\'s answer, owner and all', async () => {
    const f = fakeHub()
    const mine = slug()
    const id = `mcp:${mine}`
    await prepareConnection(call(f.hub, firstAdmin, { ...POST, body: prepareBody(mine, { personal: true }) }))
    // The row as it was stored before the owner columns existed.
    await db.prepare('UPDATE tool_connections SET owner = NULL, owner_known = 0 WHERE account_id = ?').bind(id).run()
    expect(await row(id)).toMatchObject({ owner: null, owner_known: 0 })
    const put = await updateConnection(call(f.hub, firstAdmin, { method: 'PUT', path: '', params: { id }, body: { ifRev: 1, name: 'Desk' } }))
    expect(put.status).toBe(200)
    expect(await row(id)).toMatchObject({ name: 'Desk', owner: mid(firstAdmin), owner_known: 1 })
  })
})

describe('removing a member removes their personal connections, as route 171 does', () => {
  const POST = { method: 'POST', path: '/api/tools/connections' }
  /** A new Admin who prepares one personal connection; another Admin's personal one and an everyone's one stand by. */
  async function setUp(hub = fakeHub()) {
    const k = Math.random().toString(36).slice(2, 8)
    const leaverId = await person(stores, { email: `l-${k}@example.test`, subject: `l-${k}`, role: 'admin' })
    const leaver = personPrincipal(leaverId, 'admin')
    const [theirs, others, team] = [slug(), slug(), slug()]
    expect((await prepareConnection(call(hub.hub, leaver, { ...POST, body: prepareBody(theirs, { personal: true }) }))).status).toBe(201)
    expect((await prepareConnection(call(hub.hub, firstAdmin, { ...POST, body: prepareBody(others, { personal: true }) }))).status).toBe(201)
    expect((await prepareConnection(call(hub.hub, firstAdmin, { ...POST, body: prepareBody(team) }))).status).toBe(201)
    return { ...hub, leaverId, theirs: `mcp:${theirs}`, others: `mcp:${others}`, team: `mcp:${team}` }
  }
  const removeAs = async (hub: ConnectionsGateway, id: string) => {
    const rev = (await stores.members.get(id))!.rev
    const { c } = ctx(stores, firstAdmin, { method: 'DELETE', path: `/api/members/${id}?ifRev=${rev}`, params: { id }, nowMs: T })
    return removeMember({ ...c, env: { ...recordingAgent().env, HUB_CONNECT: hub } } as unknown as Parameters<typeof removeMember>[0])
  }

  it('their own go (revoked at the hub, a tombstone and a line by the removing Admin); no one else\'s is touched', async () => {
    const f = await setUp()
    const since = await lastLineId(db)
    expect((await removeAs(f.hub, f.leaverId)).status).toBe(200)
    expect(f.calls.filter(c => c.method === 'removeConnection').map(c => (c.req as { accountId: string }).accountId)).toEqual([f.theirs])
    expect(f.held.has(f.theirs)).toBe(false)
    expect(await row(f.theirs)).toMatchObject({ removed: 'removed' })
    expect(await linesFor(since, f.theirs)).toEqual([['connection.removed', mid(firstAdmin), { accountId: f.theirs, revoked: true }]])
    for (const id of [f.others, f.team]) {
      expect(f.held.has(id)).toBe(true)
      expect(await row(id)).toMatchObject({ removed: null })
    }
  })

  it('one the hub lists but can\'t read now goes when the copy names them its owner', async () => {
    const f = await setUp()
    const unreadable: ConnectionsGateway = {
      ...f.hub,
      listConnections: async () => ({ ok: true, value: [...f.held.keys()].map(accountId => ({ accountId, unreadable: 'upstream_unavailable' as const })) }),
    }
    expect((await removeAs(unreadable, f.leaverId)).status).toBe(200)
    expect(f.held.has(f.theirs)).toBe(false)
    expect(f.held.has(f.others) && f.held.has(f.team)).toBe(true)
  })

  it('a copy with no row for one of theirs still ends in the line (the hub removed it, so a 404 would hide it)', async () => {
    const f = await setUp()
    await db.prepare('DELETE FROM tool_connections WHERE account_id = ?').bind(f.theirs).run()
    const since = await lastLineId(db)
    expect((await removeAs(f.hub, f.leaverId)).status).toBe(200)
    expect(f.held.has(f.theirs)).toBe(false)
    expect(await linesFor(since, f.theirs)).toEqual([['connection.removed', mid(firstAdmin), { accountId: f.theirs, revoked: true }]])
  })

  it('one connection that throws doesn\'t strand the next, and says so at error level', async () => {
    const f = await setUp()
    const second = slug()
    expect((await prepareConnection(call(f.hub, personPrincipal(f.leaverId, 'admin'), { ...POST, body: prepareBody(second, { personal: true }) }))).status).toBe(201)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    let first = true
    const flaky: ConnectionsGateway = {
      ...f.hub,
      removeConnection: async (scope, req) => {
        if (first) { first = false; throw new Error('hub fell over') }
        return f.hub.removeConnection(scope, req)
      },
    }
    expect((await removeAs(flaky, f.leaverId)).status).toBe(200)
    const gone = [f.theirs, `mcp:${second}`].filter(id => !f.held.has(id))
    expect(gone).toHaveLength(1)
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connection_left', memberId: f.leaverId }))
    err.mockRestore()
  })

  it('a removal whose hub call failed is finished by the next Admin read of the list; a Member\'s read and an active owner change nothing', async () => {
    const f = await setUp()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down: ConnectionsGateway = { ...f.hub, removeConnection: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'down' } }) }
    expect((await removeAs(down, f.leaverId)).status).toBe(200)
    expect(f.held.has(f.theirs)).toBe(true)
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connection_left', memberId: f.leaverId }))
    err.mockRestore()
    const listed = [{ owner: f.leaverId }, { owner: mid(firstAdmin) }, { owner: null }]
    const get = { method: 'GET', path: '/api/tools' }
    await removeLeftConnections(call(f.hub, personPrincipal(mid(firstAdmin), 'member'), get), listed)
    expect(f.held.has(f.theirs)).toBe(true)
    const since = await lastLineId(db)
    await removeLeftConnections(call(f.hub, firstAdmin, get), listed)
    expect(f.held.has(f.theirs)).toBe(false)
    expect(await row(f.theirs)).toMatchObject({ removed: 'removed' })
    expect(await linesFor(since, f.theirs)).toEqual([['connection.removed', mid(firstAdmin), { accountId: f.theirs, revoked: true, retry: true }]])
    // Their own and the brand's stay, and a pass with nothing left calls the hub for no removal.
    expect(f.held.has(f.others) && f.held.has(f.team)).toBe(true)
    const calls = f.calls.length
    await removeLeftConnections(call(f.hub, firstAdmin, get), listed)
    expect(f.calls.slice(calls).filter(c => c.method === 'removeConnection')).toEqual([])
  })

  it('retries a leftover the hub lists unreadable from the copy owner, and asks members once for every owner', async () => {
    const f = await setUp()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down: ConnectionsGateway = { ...f.hub, removeConnection: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'down' } }) }
    expect((await removeAs(down, f.leaverId)).status).toBe(200)
    err.mockRestore()
    const unreadable: ConnectionsGateway = { ...f.hub, listConnections: async () => ({ ok: true, value: [...f.held.keys()].map(accountId => ({ accountId, unreadable: 'upstream_unavailable' as const })) }) }
    const asked: string[] = []
    const spyStores = { ...stores, members: { ...stores.members, get: async (id: string) => { asked.push(`get:${id}`); return stores.members.get(id) }, removedAmong: async (ids: readonly string[]) => { asked.push(`removedAmong:${ids.length}`); return stores.members.removedAmong(ids) } } }
    const since = await lastLineId(db)
    const { c } = ctx(spyStores, firstAdmin, { method: 'GET', path: '/api/tools', nowMs: T })
    await removeLeftConnections({ ...c, env: { HUB_CONNECT: unreadable, BRAND_AGENT: noBrandAgent } } as unknown as Parameters<typeof removeLeftConnections>[0], [{ owner: mid(firstAdmin) }, { owner: mid(admin) }], [{ accountId: f.theirs, owner: f.leaverId }])
    expect(asked).toEqual(['removedAmong:3'])
    expect(f.held.has(f.theirs)).toBe(false)
    expect(await linesFor(since, f.theirs)).toEqual([['connection.removed', mid(firstAdmin), { accountId: f.theirs, revoked: true, retry: true }]])
  })

  it('a hub that can\'t list still answers the removal, and says so at error level', async () => {
    const f = await setUp()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down: ConnectionsGateway = { ...f.hub, listConnections: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'down' } }) }
    expect((await removeAs(down, f.leaverId)).status).toBe(200)
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connections_left', memberId: f.leaverId, code: 'upstream_unavailable' }))
    expect(f.held.has(f.theirs)).toBe(true)
    err.mockRestore()
  })
})
