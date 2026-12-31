// Routes 169, 164, 171, 166 and 69 leave the copy the prompt reads current (a confirmed
// write tool "No such tool available" in the first turn after the confirm, because the prompt builder read the D1 copy
// (`promptConnections`) before anything had copied the hub's confirmed tools into it). On the real migrations, a
// stateful fake hub, the real handlers and the real prompt builder; no route 70 call and no sync of the turn's in between.
// Ways it can fail, written down first:
//  1. after 169 confirms a write tool, the copy still says `new`: promptConnections names no write, the turn's `actions`
//     is false (the tool isn't offered);
//  2. after 164 flips trust, the prompt still lists the connection as untrusted, or (a connection the copy lacks) lists
//     it not at all;
//  3. after 171 removes a connection, the prompt still names it;
//  4. a refresh that fails (the hub's list refused, unreadable or throwing) fails the route that already changed the hub,
//     or goes unlogged, or the next sync can't catch the copy up;
//  5. the refresh writes what the later sync writes again (a second `connection.tool_changed` line or notice), or touches
//     a connection the route didn't change;
//  6. after a sign-in again (69) or a new key (166) over tools an Admin confirmed, the hub has the connection live with
//     no review, but the copy still says it waits, so the prompt doesn't name it.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, ConnectionView, HubResult } from '../../../hub/index/contract.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../../db/test-support.ts'
import { syncConnections } from '../../db/tool-connections.ts'
import { ceiling, resetPermissions } from '../../permissions/test-support.ts'
import { promptConnections, turnPromptDeps, turnSystemPrompt } from '../../prompt/connected.ts'
import type { TurnPromptDeps } from '../../prompt/connected.ts'
import { removeConnection } from './registry.ts'
import { confirmConnectionTools } from './tools.ts'
import { setConnectionCredential } from './credential.ts'
import { connectCallback } from '../connect.ts'
import { setConnectionTrusted } from './trusted.ts'

const db = env.DB
const stores = openStores(env)
// A time in the past: the copy's freshness stamp is the real clock after the hub answers, so every seed is older.
const T = Date.now() - 3_600_000
const H = (c: string) => c.repeat(64)

type HubTool = { name: string; hubName: string; defHash: string; mode: 'new' | 'read' | 'write' | 'ask' | 'off'; hidden: 'changed' | 'gone' | 'rejected' | null }
type Held = { view: ConnectionView; tools: HubTool[] }

const viewOf = (s: string, over: Partial<ConnectionView> = {}): ConnectionView => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null,
  destinations: { mcp: `https://${s}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
  era: null, settings: {}, trusted: false, paused: false, state: 'live',
  list: { fetchedAtMs: T - 1000, ttlMs: 60_000, complete: true }, owner: null, ...over,
})
const toolsOf = (s: string): HubTool[] => [
  { name: 'notes_read', hubName: `${s}_notes_read`, defHash: H('a'), mode: 'new', hidden: null },
  { name: 'notes_write', hubName: `${s}_notes_write`, defHash: H('b'), mode: 'new', hidden: null },
]

/** A stateful hub: what the routes change is what its list then answers. `listFails` plants a failing list. */
function fakeHub() {
  const held = new Map<string, Held>()
  const state: { listFails?: 'throw' | 'refused' | 'unreadable' } = {}
  /** Each list read's options, in order (`undefined`: every connection). */
  const listAsked: ({ only?: string } | undefined)[] = []
  const hub = {
    // As the hub: `only` answers that one connection, or none.
    async listConnections(_scope: CallerScope, options?: { only?: string }): Promise<HubResult<never>> {
      listAsked.push(options)
      if (state.listFails === 'throw') throw new Error('hub unreachable')
      if (state.listFails === 'refused') return { ok: false, error: { code: 'upstream_unavailable', message: 'down' } }
      if (state.listFails === 'unreadable') return { ok: true, value: 'not a list' as never }
      const listed = [...held.values()].filter(h => options?.only === undefined || h.view.accountId === options.only)
      return { ok: true, value: listed.map(h => ({ ...h.view, tools: h.tools })) as never }
    },
    async getConnection(_scope: CallerScope, req: { accountId: string }): Promise<HubResult<ConnectionView>> {
      const h = held.get(req.accountId)
      return h ? { ok: true, value: h.view } : { ok: false, error: { code: 'unknown_tool', message: 'unknown' } }
    },
    async confirmConnectionTools(_scope: CallerScope, req: { accountId: string; generation: number; ifRev: number; tools: { name: string; defHash: string; mode: 'read' | 'write' | 'ask' | 'off' }[] }): Promise<HubResult<{ policyRev: number }>> {
      const h = held.get(req.accountId)
      if (!h) return { ok: false, error: { code: 'unknown_tool', message: 'unknown' } }
      if (h.view.generation !== req.generation || h.view.policyRev !== req.ifRev) return { ok: false, error: { code: 'connect_stale', message: 'stale' } }
      for (const t of req.tools) {
        const own = h.tools.find(x => x.name === t.name && x.defHash === t.defHash)
        if (own) own.mode = t.mode
      }
      h.view = { ...h.view, policyRev: h.view.policyRev + 1 }
      return { ok: true, value: { policyRev: h.view.policyRev } }
    },
    async setTrusted(_scope: CallerScope, req: { accountId: string; trusted: boolean; ifRev: number }): Promise<HubResult<{ trusted: boolean; policyRev: number }>> {
      const h = held.get(req.accountId)
      if (!h) return { ok: false, error: { code: 'unknown_tool', message: 'unknown' } }
      if (h.view.policyRev !== req.ifRev) return { ok: false, error: { code: 'connect_stale', message: 'stale' } }
      if (h.view.trusted !== req.trusted) h.view = { ...h.view, trusted: req.trusted, policyRev: h.view.policyRev + 1 }
      return { ok: true, value: { trusted: h.view.trusted, policyRev: h.view.policyRev } }
    },
    // A credential the hub took over tools whose confirms it kept: a new generation, live at once (hub record.ts).
    async setConnectionCredential(_scope: CallerScope, req: { accountId: string }): Promise<HubResult<{ state: string }>> {
      const h = held.get(req.accountId)
      if (!h) return { ok: false, error: { code: 'unknown_tool', message: 'unknown' } }
      h.view = { ...h.view, generation: h.view.generation + 1, state: 'live', list: null }
      return { ok: true, value: { state: 'live' } }
    },
    async completeConnect(_scope: CallerScope, req: { state: string }): Promise<HubResult<{ accountId: string }>> {
      const h = held.get(req.state)
      if (!h) return { ok: false, error: { code: 'state_invalid', message: 'state' } }
      h.view = { ...h.view, generation: h.view.generation + 1, state: 'live', list: null }
      return { ok: true, value: { accountId: h.view.accountId } }
    },
    async removeConnection(_scope: CallerScope, req: { accountId: string }): Promise<HubResult<{ revoked: boolean; generation: number }>> {
      // The hub's tombstone is one generation past the record it removes.
      const generation = (held.get(req.accountId)?.view.generation ?? 0) + 1
      held.delete(req.accountId)
      return { ok: true, value: { revoked: true, generation } }
    },
  }
  return { hub, held, state, listAsked }
}

let firstAdmin: Principal
beforeAll(async () => {
  const s = `ih-cs-${Math.random().toString(36).slice(2, 8)}`
  firstAdmin = personPrincipal(await person(stores, { email: `${s}@example.test`, subject: s, role: 'admin' }), 'admin')
})
beforeEach(async () => {
  await db.prepare('DELETE FROM tool_connection_tools').run()
  await db.prepare('DELETE FROM tool_connections').run()
  await resetPermissions(db)
  await ceiling(db, 'mcp.tool.call', { enabled: true, perDayMax: 50, loweredRev: 1 })
})
afterEach(() => vi.restoreAllMocks())

let u = 0
const slug = () => `cs${++u}${Math.random().toString(36).slice(2, 6)}`

/** The hub's connection exists, the copy was synced once (every tool still `new`) and carries the name a prepare typed. */
async function seed(f: ReturnType<typeof fakeHub>, s: string, over: Partial<ConnectionView> = {}): Promise<string> {
  const id = `mcp:${s}`
  f.held.set(id, { view: viewOf(s, over), tools: toolsOf(s) })
  expect(await stores.toolConnections.sync({ hub: f.hub, requestId: reqId(), now: () => T, log: () => {} })).toMatchObject({ ok: true })
  await db.prepare('UPDATE tool_connections SET name = ?, about = ? WHERE account_id = ?').bind('Help desk', 'Tickets', id).run()
  return id
}

const route = (f: ReturnType<typeof fakeHub>, method: string, id: string, body?: unknown, nowMs = T) => {
  const { c } = ctx(stores, firstAdmin, { method, path: '', params: { id }, ...(body !== undefined ? { body } : {}), nowMs })
  return { ...c, env: { HUB_CONNECT: f.hub } } as unknown as Parameters<typeof confirmConnectionTools>[0]
}
const confirm = (f: ReturnType<typeof fakeHub>, id: string, ifRev: number, tools: { name: string; defHash: string; mode: 'read' | 'write' | 'off' }[]) =>
  confirmConnectionTools(route(f, 'PUT', id, { generation: 1, ifRev, tools }))
/** A card waiting for one of the connection's tools. */
async function waitingCard(id: string, tool: string): Promise<string> {
  const card = `ac_${slug()}`
  await db.prepare(
    `INSERT INTO outbox_actions (id, state, verdict, asked_by, approver, approver_kind, origin, via, chat_id, account_id, account_gen, operation, policy_rev, scope_json,
       scope_key, args_json, payload_hash, records, units, card_json, created_at_ms, updated_at_ms, expires_at_ms)
     VALUES (?, 'waiting', 'exact', 'm_x', 'role:admin', 'admins', 'chat', 'tool', 'c_x', ?, 1, 'mcp.tool.call', 1, ?, 'k', '{}', ?, 1, 1, '{}', ?, ?, ?)`,
  ).bind(card, id, JSON.stringify({ connection: id, tool }), card, T, T, T + 7 * 86_400_000).run()
  return card
}
const WRITE_ON = [{ name: 'notes_read', defHash: H('a'), mode: 'read' as const }, { name: 'notes_write', defHash: H('b'), mode: 'write' as const }]

/** The turn's prompt over this D1. The accounts read is stubbed (none connected). */
const turnPrompt = (): Promise<{ actions?: boolean; text: string }> => {
  // The hub lists a write tool now, so the prompt's connected-write line follows the copy; every connection is everyone's.
  const hub = { listConnections: async () => ({ ok: true, value: (await db.prepare('SELECT account_id FROM tool_connections').all<{ account_id: string }>()).results.map(r => ({ accountId: r.account_id, owner: null })) }), listWriteTools: async () => ({ ok: true, value: [{ accountId: 'mcp:notes', name: 'notes_write', hubName: 'notes_notes_write', description: 'Write.', inputSchema: { type: 'object' }, defHash: 'b'.repeat(64), generation: 1, policyRev: 1, trusted: false, mode: 'ask' as const }] }) }
  const deps: TurnPromptDeps = { ...turnPromptDeps({ DB: db, HUB_CONNECT: hub }, null), gateway: { listAccounts: async () => ({ ok: true, value: [] }) } }
  return turnSystemPrompt(deps, 't_copy_sync')
}
const toolRows = async (id: string) =>
  (await db.prepare('SELECT name, mode, hidden, generation FROM tool_connection_tools WHERE account_id = ? ORDER BY name').bind(id).all()).results

describe('route 169: a confirmed tool is in the prompt at once (failure 1)', () => {
  it('before: all tools new, the connection is not named and no write is offered', async () => {
    const f = fakeHub()
    await seed(f, slug())
    expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: [], dropped: 0, unknown: 0 })
    expect((await turnPrompt()).actions).toBe(false)
  })

  it('after the confirm, with no route 70 and no turn-start sync: promptConnections names the write, the turn\'s actions is true', async () => {
    const f = fakeHub()
    const s = slug()
    const id = await seed(f, s)
    const r = await confirm(f, id, 1, WRITE_ON)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ rev: 2 })
    expect(await toolRows(id)).toEqual([
      { name: 'notes_read', mode: 'read', hidden: null, generation: 1 },
      { name: 'notes_write', mode: 'write', hidden: null, generation: 1 },
    ])
    expect(await promptConnections(db, true, null)).toEqual({ list: [{ slug: s, name: 'Help desk', about: 'Tickets', trusted: false, reads: 1, writes: 1 }], stopped: [], dropped: 0, unknown: 0 })
    const p = await turnPrompt()
    expect(p.actions).toBe(true)
    expect(p.text).toContain(`Help desk (\`${s}_*\`)`)
  })

  it('a rerun by the full sync (route 70, a turn start) writes nothing more: no second line, no second notice', async () => {
    const f = fakeHub()
    const id = await seed(f, slug())
    expect((await confirm(f, id, 1, WRITE_ON)).status).toBe(200)
    const lines = async (since: number) => (await linesSince(db, since)).filter(l => l.target_id === id).map(l => l.action)
    const notices = async () => (await db.prepare('SELECT COUNT(*) AS n FROM notices').first<number>('n'))!
    const since = await lastLineId(db)
    const noticesBefore = await notices()
    const copyBefore = await db.prepare('SELECT rev, req_id FROM tool_connections WHERE account_id = ?').bind(id).first()
    expect(await syncConnections({ db, hub: f.hub, requestId: reqId(), now: () => Date.now(), log: () => {} })).toMatchObject({ ok: true, writes: 0 })
    expect(await lines(since)).toEqual([])
    expect(await notices()).toBe(noticesBefore)
    expect(await db.prepare('SELECT rev, req_id FROM tool_connections WHERE account_id = ?').bind(id).first()).toEqual(copyBefore)
  })

  it('a refused confirm (a stale revision) changes nothing in the copy', async () => {
    const f = fakeHub()
    const id = await seed(f, slug())
    const before = await toolRows(id)
    expect((await confirm(f, id, 9, WRITE_ON)).status).toBe(409)
    expect(await toolRows(id)).toEqual(before)
    expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: [], dropped: 0, unknown: 0 })
  })

  it('only the confirmed connection is written: another connection the copy holds behind stays as it was', async () => {
    const f = fakeHub()
    const [a, b] = [slug(), slug()]
    const idA = await seed(f, a)
    const idB = `mcp:${b}`
    f.held.set(idB, { view: viewOf(b), tools: toolsOf(b) })
    await stores.toolConnections.sync({ hub: f.hub, requestId: reqId(), now: () => T, log: () => {} })
    // The hub moves b without a route 169 (its list changed); the copy is behind on b.
    f.held.get(idB)!.view = viewOf(b, { policyRev: 2, state: 'sign_in_again' })
    const bBefore = await db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(idB).first()
    expect((await confirm(f, idA, 1, WRITE_ON)).status).toBe(200)
    expect(await db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(idB).first()).toEqual(bBefore)
  })

  it('the confirm\'s copy asks the hub for the confirmed connection alone, so no other connection\'s object is read', async () => {
    const f = fakeHub()
    const [a, b] = [slug(), slug()]
    const idA = await seed(f, a)
    f.held.set(`mcp:${b}`, { view: viewOf(b), tools: toolsOf(b) })
    f.listAsked.length = 0
    expect((await confirm(f, idA, 1, WRITE_ON)).status).toBe(200)
    expect(f.listAsked).toEqual([{ only: idA }])
    expect(await toolRows(idA)).toEqual([
      { name: 'notes_read', mode: 'read', hidden: null, generation: 1 },
      { name: 'notes_write', mode: 'write', hidden: null, generation: 1 },
    ])
  })
})

describe('route 164: trust is in the prompt at once (failure 2)', () => {
  const trust = (f: ReturnType<typeof fakeHub>, id: string, trusted: boolean, ifRev: number, nowMs = T) =>
    setConnectionTrusted(route(f, 'PUT', id, { trusted, ifRev }, nowMs))

  it('a confirmed connection the copy holds: trusting it, then stopping, shows in the next prompt read each time', async () => {
    const f = fakeHub()
    const s = slug()
    const id = await seed(f, s)
    expect((await confirm(f, id, 1, WRITE_ON)).status).toBe(200)
    expect((await promptConnections(db, true, null)).list.map(c => c.trusted)).toEqual([false])
    expect((await trust(f, id, true, 2)).status).toBe(200)
    expect((await promptConnections(db, true, null)).list.map(c => c.trusted)).toEqual([true])
    expect((await turnPrompt()).text).toContain(`Trusted with other tools' data: Help desk (\`${s}_*\`); no other.`)
    expect((await trust(f, id, false, 3)).status).toBe(200)
    expect((await promptConnections(db, true, null)).list.map(c => c.trusted)).toEqual([false])
    expect((await turnPrompt()).text).toContain("None of them is trusted with other tools' data.")
  })

  it('a request clock ahead of the real one (the copy stamped by it) doesn\'t make the refresh skip a change at the same revision', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const ahead = Date.now() + 3_600_000
    f.held.set(id, { view: viewOf(s), tools: toolsOf(s) })
    await stores.toolConnections.sync({ hub: f.hub, requestId: reqId(), now: () => ahead, log: () => {} })
    // The hub's tools are confirmed without a revision move (same list, same revision); a no-op trust call then refreshes.
    for (const t of f.held.get(id)!.tools) t.mode = t.name === 'notes_write' ? 'write' : 'read'
    expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: [], dropped: 0, unknown: 0 })
    expect((await trust(f, id, false, 1, ahead)).status).toBe(200)
    expect((await promptConnections(db, true, null)).list.map(c => [c.reads, c.writes])).toEqual([[1, 1]])
  })

  it('a connection the hub holds with confirmed tools but the copy lacks: trusting it brings it in, tools and all', async () => {
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    f.held.set(id, { view: viewOf(s, { policyRev: 3 }), tools: toolsOf(s).map(t => ({ ...t, mode: t.name === 'notes_write' ? 'write' as const : 'read' as const })) })
    expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: [], dropped: 0, unknown: 0 })
    expect((await trust(f, id, true, 3)).status).toBe(200)
    expect(await promptConnections(db, true, null)).toEqual({ list: [{ slug: s, name: s, about: '', trusted: true, reads: 1, writes: 1 }], stopped: [], dropped: 0, unknown: 0 })
    expect((await turnPrompt()).actions).toBe(true)
  })
})

describe('route 171: a removed connection is out of the prompt at once (failure 3)', () => {
  it('the tombstone and the tool rows go with the route; the next prompt read names nothing', async () => {
    const f = fakeHub()
    const id = await seed(f, slug())
    expect((await confirm(f, id, 1, WRITE_ON)).status).toBe(200)
    expect((await promptConnections(db, true, null)).list).toHaveLength(1)
    const { c } = ctx(stores, firstAdmin, { method: 'DELETE', path: '', params: { id }, nowMs: T })
    const r = await removeConnection({ ...c, env: { HUB_CONNECT: f.hub } } as unknown as Parameters<typeof removeConnection>[0])
    expect(r.status).toBe(200)
    expect(await toolRows(id)).toEqual([])
    expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: [], dropped: 0, unknown: 0 })
    expect((await turnPrompt()).actions).toBe(false)
    expect((await db.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first())!.removed).toBe('removed')
  })
})

describe('a refresh that fails never fails the route; the next sync catches up (failure 4)', () => {
  const ways = { throw: 'throws', refused: 'is refused', unreadable: 'is unreadable' } as const
  for (const how of ['throw', 'refused', 'unreadable'] as const) {
    it(`the hub's list ${ways[how]}: 169 answers its rev, logs the refresh by code, the copy stays behind, a later sync brings it up`, async () => {
      const f = fakeHub()
      const id = await seed(f, slug())
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      f.state.listFails = how
      const r = await confirm(f, id, 1, WRITE_ON)
      expect(r.status).toBe(200)
      expect(await r.json()).toEqual({ rev: 2 })
      const events = logged.mock.calls.map(x => x[0] as Record<string, unknown>).filter(e => e.event === 'tool_connection_refresh_failed')
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ job: 'tool_connections.confirm', accountId: id })
      expect(events[0]!.code).toBe(how === 'unreadable' ? 'internal' : 'upstream_unavailable')
      // The hub took the confirm; the copy is behind, and the line the route wrote is there.
      expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: [], dropped: 0, unknown: 0 })
      delete f.state.listFails
      expect(await syncConnections({ db, hub: f.hub, requestId: reqId(), now: () => Date.now(), log: () => {} })).toMatchObject({ ok: true, writes: 1 })
      expect((await promptConnections(db, true, null)).list.map(c => [c.reads, c.writes])).toEqual([[1, 1]])
    })
  }

  it('164 the same: the hub\'s list throwing after the trust flip is logged and the route answers', async () => {
    const f = fakeHub()
    const id = await seed(f, slug())
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    f.state.listFails = 'throw'
    const r = await setConnectionTrusted(route(f, 'PUT', id, { trusted: true, ifRev: 1 }))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ trusted: true, rev: 2 })
    const events = logged.mock.calls.map(x => x[0] as Record<string, unknown>).filter(e => e.event === 'tool_connection_refresh_failed')
    expect(events).toMatchObject([{ job: 'tool_connections.trusted', accountId: id }])
  })
})

describe('routes 69 and 166: a sign-in again or a new key over confirmed tools is in the prompt at once (failure 6)', () => {
  /** Confirmed tools whose login or key ended: the copy last saw it waiting, so the prompt names no tool to use. */
  async function waiting(f: ReturnType<typeof fakeHub>, path: 'signin' | 'key'): Promise<{ id: string; s: string }> {
    const s = slug()
    const id = await seed(f, s, { path, state: path === 'signin' ? 'waiting_signin' : 'needs_key', list: null })
    for (const t of f.held.get(id)!.tools) t.mode = t.name === 'notes_read' ? 'read' : 'ask'
    await stores.toolConnections.sync({ hub: f.hub, requestId: reqId(), now: () => T, log: () => {} })
    // A key that ended is said as why the tool can't be used; a first sign-in that never finished isn't.
    expect(await promptConnections(db, true, null)).toEqual({ list: [], stopped: path === 'key' ? [`Help desk (\`${s}_*\`) (it needs its key again)`] : [], dropped: 0, unknown: 0 })
    return { id, s }
  }
  const named = (s: string) => ({ list: [{ slug: s, name: 'Help desk', about: 'Tickets', trusted: false, reads: 1, writes: 1 }], stopped: [], dropped: 0, unknown: 0 })

  it('route 69: the sign-in comes back, and with no route 169 and no turn-start sync the prompt names the connection', async () => {
    const f = fakeHub()
    const { id, s } = await waiting(f, 'signin')
    const { c } = ctx(stores, firstAdmin, { path: `/api/connect/callback?state=${encodeURIComponent(id)}&code=c0de`, nowMs: T })
    const r = await connectCallback({ ...c, env: { HUB_CONNECT: f.hub } } as unknown as Parameters<typeof connectCallback>[0])
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toContain('connected=1')
    expect(await db.prepare('SELECT state, generation FROM tool_connections WHERE account_id = ?').bind(id).first()).toEqual({ state: 'live', generation: 2 })
    expect(await promptConnections(db, true, null)).toEqual(named(s))
    expect((await turnPrompt()).text).toContain(`Help desk (tools named \`${s}_*\``)
  })

  it('route 166: a new key is taken, and the prompt names the connection at once; a refused key copies nothing', async () => {
    const f = fakeHub()
    const { id, s } = await waiting(f, 'key')
    const before = await db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(id).first()
    const refused = await setConnectionCredential(route({ ...f, hub: { ...f.hub, setConnectionCredential: async () => ({ ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: credential_rejected' } }) } }, 'PUT', id, { kind: 'key', key: 'k3y-value' }))
    expect(refused.status).toBe(400)
    expect(await db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(id).first()).toEqual(before)
    expect((await setConnectionCredential(route(f, 'PUT', id, { kind: 'key', key: 'k3y-value' }))).status).toBe(204)
    expect(await db.prepare('SELECT state, generation FROM tool_connections WHERE account_id = ?').bind(id).first()).toEqual({ state: 'live', generation: 2 })
    expect(await promptConnections(db, true, null)).toEqual(named(s))
  })
})

it('169 that makes a tool a read withdraws its waiting cards before it answers, and tells each one\'s task', async () => {
  const f = fakeHub()
  const id = await seed(f, slug())
  const [read, write] = [await waitingCard(id, 'notes_read'), await waitingCard(id, 'notes_write')]
  const told: string[] = []
  const c = route(f, 'PUT', id, { generation: 1, ifRev: 1, tools: WRITE_ON })
  const BRAND_AGENT = { getByName: () => ({ actionChanged: async (card: string) => { told.push(card) } }) }
  expect((await confirmConnectionTools({ ...c, env: { ...c.env, BRAND_AGENT } } as unknown as typeof c)).status).toBe(200)
  expect(told).toEqual([read])
  const states = await db.prepare('SELECT id, state FROM outbox_actions WHERE id IN (?, ?)').bind(read, write).all<{ id: string; state: string }>()
  expect(Object.fromEntries(states.results.map(r => [r.id, r.state]))).toEqual({ [read]: 'withdrawn', [write]: 'waiting' })
})
