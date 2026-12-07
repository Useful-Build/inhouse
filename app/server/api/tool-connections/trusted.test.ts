// Route 164: `PUT /api/tools/connections/:id/trusted`, on real D1 migrations with a stateful
// fake hub. Ways it can fail, written down first:
//  1. a Member flips trust (matrix refuses first; handler refuses again with no hub call or audit line), or an Admin can't;
//  2. trust is read from D1 instead of the hub: when D1 disagrees with the hub, D1 wins;
//  3. a flip does not bump `rev` (`policyRev`), does not update the copy, or writes no `connection.trusted` audit line;
//  4. a no-op trust write emits a duplicate audit line, or a stale `ifRev` does not return 409 with `{ current }`;
//  5. a missing/malformed connection id answers anything other than 404, or malformed body reaches the hub.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
afterEach(() => vi.restoreAllMocks())
import type { CallerScope, ConnectionView, HubResult } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../../db/test-support.ts'
import { setConnectionTrusted } from './trusted.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
let u = 0
const slug = () => `tr${++u}${Math.random().toString(36).slice(2, 7)}`
const mid = (p: Principal): string => ('memberId' in p ? p.memberId : '')
const json = async (r: Response) => (await r.json()) as Record<string, any>
const row = async (id: string) => db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(id).first<Record<string, unknown>>()
const linesFor = async (since: number, id: string) => (await linesSince(db, since)).filter(l => l.target_id === id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])

const destinations = (s: string) => ({ mcp: `https://${s}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null })
const view = (s: string, over: Partial<ConnectionView> = {}): ConnectionView => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null,
  destinations: destinations(s), era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null, ...over,
})

function fakeHub(refuseSetTrusted?: { code: string; message: string }) {
  const held = new Map<string, ConnectionView>()
  const calls: { method: string; scope: CallerScope; req: unknown }[] = []
  const hub = {
    async setTrusted(scope: CallerScope, req: { actor: unknown; accountId: string; trusted: boolean; ifRev: number }): Promise<HubResult<{ trusted: boolean; policyRev: number }>> {
      calls.push({ method: 'setTrusted', scope, req })
      if (refuseSetTrusted) return { ok: false, error: refuseSetTrusted as never }
      const v = held.get(req.accountId)
      if (!v) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
      if (v.policyRev !== req.ifRev) return { ok: false, error: { code: 'connect_stale', message: 'stale: ifRev' } }
      if (v.trusted === req.trusted) return { ok: true, value: { trusted: v.trusted, policyRev: v.policyRev } }
      const next = { ...v, trusted: req.trusted, policyRev: v.policyRev + 1 }
      held.set(req.accountId, next)
      return { ok: true, value: { trusted: next.trusted, policyRev: next.policyRev } }
    },
    // Route 164's refresh reads the hub's list: each held connection, with no tool.
    async listConnections(scope: CallerScope): Promise<HubResult<never>> {
      calls.push({ method: 'listConnections', scope, req: null })
      return { ok: true, value: [...held.values()].map(v => ({ ...v, tools: [] })) as never }
    },
    async getConnection(scope: CallerScope, req: { actor: unknown; accountId: string }): Promise<HubResult<ConnectionView>> {
      calls.push({ method: 'getConnection', scope, req })
      const v = held.get(req.accountId)
      return v ? { ok: true, value: v } : { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
    },
  }
  return { hub, held, calls }
}

let inhouse: Principal
let admin: Principal
let member: Principal
beforeAll(async () => {
  const s = `ih-tr-${Math.random().toString(36).slice(2, 8)}`
  const ih = await stores.members.resolveInhouse({ subject: s, email: `${s}@example.test`, requestId: reqId(), nowMs: T })
  inhouse = { kind: 'inhouse', memberId: ih.memberId, subject: ih.subject, grant: null, requestId: reqId(), expMs: 4_102_444_800_000 }
  const k = Math.random().toString(36).slice(2, 8)
  admin = personPrincipal(await person(stores, { email: `a-tr-${k}@example.test`, subject: `a-tr-${k}`, role: 'admin' }), 'admin')
  member = personPrincipal(await person(stores, { email: `m-tr-${k}@example.test`, subject: `m-tr-${k}`, role: 'member' }), 'member')
})

const call = (hub: unknown, p: Principal, id: string, body: unknown) => {
  const { c } = ctx(stores, p, { method: 'PUT', path: `/api/tools/connections/${id}/trusted`, params: { id }, body, nowMs: T })
  return { ...c, env: { HUB_CONNECT: hub } } as unknown as Parameters<typeof setConnectionTrusted>[0]
}

describe('Route 164 PUT /api/tools/connections/:id/trusted (M4-L, N49)', () => {
  it('matrix and handler refuse a Member with 403, no hub call, no audit line', async () => {
    const row164 = accessMatrix.find(x => x.method === 'PUT' && x.pattern === '/api/tools/connections/:id/trusted')!
    expect(checkAccess(member, row164, undefined, T)).toEqual({ refused: 'forbidden' })
    expect(checkAccess(admin, row164, undefined, T)).toEqual({ ok: true })
    expect(checkAccess(inhouse, row164, undefined, T)).toEqual({ ok: true })

    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    f.held.set(id, view(s))
    const since = await lastLineId(db)

    for (const p of [member]) {
      const r = await setConnectionTrusted(call(f.hub, p, id, { trusted: true, ifRev: 1 }))
      expect(r.status).toBe(403)
      expect(await json(r)).toEqual({ error: { code: 'forbidden' } })
    }
    expect(f.calls).toEqual([])
    expect(await linesSince(db, since)).toEqual([])
  })

  it('an Admin flips trust as the Inhouse team does: the hub is told an Admin acts, and the line names them', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    f.held.set(id, view(s))
    const since = await lastLineId(db)
    const r = await setConnectionTrusted(call(f.hub, admin, id, { trusted: true, ifRev: 1 }))
    expect(r.status).toBe(200)
    expect(f.calls.filter(c => c.method === 'setTrusted').map(c => (c.req as { actor: unknown }).actor)).toEqual([{ kind: 'admin', memberId: mid(admin) }])
    expect(await linesFor(since, id)).toEqual([['connection.trusted', mid(admin), { accountId: id, trusted: true, policyRev: 2 }]])
  })

  it('flips trust via hub, bumps rev, updates copy, writes audit line; same-value write does not add another line', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const initial = view(s)
    f.held.set(id, initial)
    await stores.toolConnections.prepared(initial, { name: 'CRM Desk', about: 'Contacts' }, { actorId: mid(inhouse), requestId: reqId(), nowMs: T - 10 })
    const since = await lastLineId(db)

    const on = await setConnectionTrusted(call(f.hub, inhouse, id, { trusted: true, ifRev: 1 }))
    expect(on.status).toBe(200)
    expect(await json(on)).toEqual({ trusted: true, rev: 2 })
    expect(await row(id)).toMatchObject({ trusted: 1, policy_rev: 2 })
    expect(await linesFor(since, id)).toEqual([
      ['connection.trusted', mid(inhouse), { accountId: id, trusted: true, policyRev: 2 }],
    ])

    // Same trust state: no bump, no duplicate line.
    const same = await setConnectionTrusted(call(f.hub, inhouse, id, { trusted: true, ifRev: 2 }))
    expect(same.status).toBe(200)
    expect(await json(same)).toEqual({ trusted: true, rev: 2 })
    expect(await linesFor(since, id)).toHaveLength(1)

    const off = await setConnectionTrusted(call(f.hub, inhouse, id, { trusted: false, ifRev: 2 }))
    expect(off.status).toBe(200)
    expect(await json(off)).toEqual({ trusted: false, rev: 3 })
    expect(await row(id)).toMatchObject({ trusted: 0, policy_rev: 3 })
    expect(await linesFor(since, id)).toEqual([
      ['connection.trusted', mid(inhouse), { accountId: id, trusted: true, policyRev: 2 }],
      ['connection.trusted', mid(inhouse), { accountId: id, trusted: false, policyRev: 3 }],
    ])
  })

  it('believes the hub over a tampered D1 copy and resolves stale ifRev as 409 conflict with current detail', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const initial = view(s, { policyRev: 2, trusted: false })
    f.held.set(id, initial)
    await stores.toolConnections.prepared(view(s, { policyRev: 1, trusted: false }), { name: 'Tampered', about: 'Local copy' }, { actorId: mid(inhouse), requestId: reqId(), nowMs: T - 10 })
    // Corrupt the D1 copy directly: D1 claims trusted=1 & policy_rev=1, while hub is trusted=false & policy_rev=2.
    await db.prepare('UPDATE tool_connections SET trusted = 1, policy_rev = 1 WHERE account_id = ?').bind(id).run()

    // Trying to flip with D1's stale rev=1 is refused 409 by the hub with the hub's current view (trusted: false, rev: 2).
    const stale = await setConnectionTrusted(call(f.hub, inhouse, id, { trusted: false, ifRev: 1 }))
    expect(stale.status).toBe(409)
    expect(await json(stale)).toEqual({
      error: {
        code: 'conflict',
        current: {
          id, slug: s, name: 'Tampered', about: 'Local copy', generation: 1, rev: 2, transport: 'https', path: 'none', connector: null,
          destinations: destinations(s), era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null,
        },
      },
    })

    // Using hub's rev=2 flips trust false -> true even though D1 claimed trusted=1, syncing D1 back to policyRev=3.
    const flipped = await setConnectionTrusted(call(f.hub, inhouse, id, { trusted: true, ifRev: 2 }))
    expect(flipped.status).toBe(200)
    expect(await json(flipped)).toEqual({ trusted: true, rev: 3 })
    expect(await row(id)).toMatchObject({ trusted: 1, policy_rev: 3 })
  })

  it('handles missing D1 copy (writes audit line alone), invalid ids (404), invalid bodies (400), and hub errors', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    f.held.set(id, view(s))
    const since = await lastLineId(db)

    // No D1 row yet: still commits hub trust and writes connection.trusted audit line; the refresh then copies the hub's row.
    const okNoRow = await setConnectionTrusted(call(f.hub, inhouse, id, { trusted: true, ifRev: 1 }))
    expect(okNoRow.status).toBe(200)
    expect(await json(okNoRow)).toEqual({ trusted: true, rev: 2 })
    expect(await row(id)).toMatchObject({ account_id: id, slug: s, name: s, about: '', trusted: 1, policy_rev: 2, generation: 1, removed: null })
    expect(await linesFor(since, id)).toEqual([
      ['connection.trusted', mid(inhouse), { accountId: id, trusted: true, policyRev: 2 }],
    ])

    // Invalid ids: 404 before hub call.
    const callsBefore = f.calls.length
    for (const badId of ['slack:workspace', 'mcp:Bad', 'mcp:a']) {
      expect((await setConnectionTrusted(call(f.hub, inhouse, badId, { trusted: true, ifRev: 1 }))).status).toBe(404)
    }
    // Invalid bodies: 400 before hub call.
    for (const badBody of [{}, { trusted: 'yes', ifRev: 1 }, { trusted: true, ifRev: 0 }, { trusted: true, ifRev: 1, extra: 1 }]) {
      expect((await setConnectionTrusted(call(f.hub, inhouse, id, badBody))).status).toBe(400)
    }
    expect(f.calls.length).toBe(callsBefore)

    // Missing connection on hub -> 404.
    const missing = await setConnectionTrusted(call(f.hub, inhouse, 'mcp:nobodyhere', { trusted: true, ifRev: 1 }))
    expect(missing.status).toBe(404)

    // Upstream failure does not echo message.
    const down = fakeHub({ code: 'upstream_unavailable', message: 'secret trace detail' })
    const rDown = await setConnectionTrusted(call(down.hub, inhouse, id, { trusted: true, ifRev: 1 }))
    expect(rDown.status).toBe(503)
    expect(await json(rDown)).toEqual({ error: { code: 'unavailable' } })
  })

  it('a hub without a list (the refresh can\'t read it): the flip still answers and audits, the refresh is logged, no row is made', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    f.held.set(id, view(s))
    const { listConnections: _l, ...hub } = f.hub
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const since = await lastLineId(db)
    const r = await setConnectionTrusted(call(hub, inhouse, id, { trusted: true, ifRev: 1 }))
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ trusted: true, rev: 2 })
    expect(await row(id)).toBeNull()
    expect(await linesFor(since, id)).toEqual([['connection.trusted', mid(inhouse), { accountId: id, trusted: true, policyRev: 2 }]])
    expect(logged.mock.calls.map(x => x[0]).filter(e => e.event === 'tool_connection_refresh_failed')).toMatchObject([{ job: 'tool_connections.trusted', accountId: id, code: 'upstream_unavailable' }])
  })

  it('keeps synced_at_ms monotonic on equal policy_rev and still audits when the D1 row is removed', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await stores.toolConnections.prepared(view(s, { policyRev: 2, trusted: false }), { name: 'Monotonic', about: 'Sync' }, { actorId: mid(inhouse), requestId: reqId(), nowMs: T + 500 })
    const since = await lastLineId(db)

    // Equal policy_rev at an earlier clock must NOT move synced_at_ms backwards.
    await stores.toolConnections.trusted(id, { trusted: true, policyRev: 2, audit: false }, { actorId: mid(inhouse), requestId: reqId(), nowMs: T })
    expect(await row(id)).toMatchObject({ policy_rev: 2, synced_at_ms: T + 500 })
    expect(await linesFor(since, id)).toEqual([])

    // Removing the D1 copy creates a 'removed' tombstone; an audited trusted() write must keep the tombstone AND record the audit line.
    await stores.toolConnections.removed(id, true, { actorId: mid(inhouse), requestId: reqId(), nowMs: T + 600 })
    const afterRemove = await lastLineId(db)
    await stores.toolConnections.trusted(id, { trusted: true, policyRev: 3, audit: true }, { actorId: mid(inhouse), requestId: reqId(), nowMs: T + 700 })
    expect(await row(id)).toMatchObject({ removed: 'removed', policy_rev: 2 })
    expect(await linesFor(afterRemove, id)).toEqual([
      ['connection.trusted', mid(inhouse), { accountId: id, trusted: true, policyRev: 3 }],
    ])
  })
})
