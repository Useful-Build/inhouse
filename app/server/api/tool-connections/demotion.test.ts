// Making an Admin a Member (route 5) removes their own ("Just me") connections as removing a person does, on the real
// migrations with a fake hub. Ways it can fail, written down first:
//  1. the connection stays, or a card on it is handed to the Admins instead of withdrawn;
//  2. an Admin who demotes themselves can no longer write "Members can use changes", and the removal stops half done;
//  3. a hub that fails midway, or a removal that stops after the hub's part, leaves a card another Admin may approve, says
//     nothing, or is never finished;
//  4. a promotion, a refused demotion or a role they already have removes something, or a team tool they connected goes.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionView } from '../../../hub/index/contract.ts'
import { MEMBERS_APPROVE_SETTING } from '../../../shared/contract/settings-table.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal } from '../../db/test-support.ts'
import { newActionId } from '../../outbox/sql.ts'
import { POLICY_REV } from '../../permissions/policy.ts'
import { changeMemberRole } from '../members.ts'
import type { ConnectionsGateway } from './kit.ts'
import { removeLeftConnections } from './registry.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
let u = 0
const uniq = () => `d${++u}${Math.random().toString(36).slice(2, 7)}`

type Hub = Pick<ConnectionsGateway, 'getConnection' | 'removeConnection' | 'listConnections'>
const down = async () => ({ ok: false as const, error: { code: 'upstream_unavailable' as const, message: 'down' } })
const WITHDRAWN = { state: 'withdrawn', approver_kind: 'person', lapsed_reason: 'account_changed' }

let boss: string
let ada: string
let held: Map<string, ConnectionView>
let removes: string[]
let hub: Hub
/** Ada's own connection, one the whole team uses, and the other Admin's own. */
let own: string
let team: string
let others: string

beforeEach(async () => {
  const admin = () => { const k = uniq(); return person(stores, { email: `${k}@example.test`, subject: k, role: 'admin' }) }
  boss = await admin()
  ada = await admin()
  held = new Map()
  removes = []
  const connection = (owner: string | null) => {
    const slug = uniq()
    held.set(`mcp:${slug}`, {
      accountId: `mcp:${slug}`, slug, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, era: null, settings: {},
      destinations: { mcp: `https://${slug}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
      trusted: false, paused: false, state: 'live', list: null, owner,
    })
    return `mcp:${slug}`
  }
  own = connection(ada)
  team = connection(null)
  others = connection(boss)
  hub = {
    listConnections: async () => ({ ok: true, value: [...held.values()].map(v => ({ ...v, tools: [] })) }),
    // The hub's owner check: a personal connection is unknown to anyone but its owner.
    getConnection: async (_scope, req) => {
      const v = held.get(req.accountId)
      return v && (v.owner === null || v.owner === req.actor.memberId) ? { ok: true, value: v } : { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
    },
    removeConnection: async (_scope, req) => { removes.push(req.accountId); held.delete(req.accountId); return { ok: true, value: { revoked: true, generation: 2 } } },
  }
  expect(await stores.toolConnections.sync({ hub, requestId: uniq(), now: () => T, log: () => {} })).toMatchObject({ ok: true })
})

/** One action on `accountId` asked by `asker` for their own OK, written directly. */
async function card(accountId: string, asker: string, state: 'waiting' | 'approved' = 'waiting'): Promise<string> {
  const id = newActionId()
  await db.prepare(
    `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
       policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, approved_rev, attempt, expires_at_ms,
       created_at_ms, updated_at_ms)
     VALUES (?, 2, ?, 'ask', 'chat', 'tool', ?, ?, 'c_demotion', ?, 1, 'mcp.tool.call', ?, '{}', '', '{}', ?, 1, 1, '{}', ?, 0, ?, ?, ?)`,
  ).bind(id, state, asker, asker, accountId, POLICY_REV, `h_${id}`, state === 'waiting' ? null : 2, T + 86_400_000, T, T).run()
  return id
}
const cardNow = (id: string) => db.prepare('SELECT state, approver_kind, lapsed_reason FROM outbox_actions WHERE id = ?').bind(id).first()
const removedMark = (id: string) => db.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first<string | null>('removed')
const linesFor = async (since: number, id: string) => (await linesSince(db, since)).filter(l => l.target_id === id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])

/** Route 5 by `by`, and the cards BrandAgent was told of. */
async function roleTo(role: 'admin' | 'member', o: { by?: string; id?: string; hub?: Hub; ifRev?: number } = {}) {
  const id = o.id ?? ada
  const told: string[] = []
  const ifRev = o.ifRev ?? (await stores.members.get(id))!.rev
  const { c } = ctx(stores, personPrincipal(o.by ?? boss, 'admin'), { method: 'PUT', path: `/api/members/${id}/role`, params: { id }, body: { role, ifRev }, nowMs: T })
  const bindings = { HUB_CONNECT: o.hub ?? hub, BRAND_AGENT: { getByName: () => ({ actionChanged: async (a: string) => { told.push(a) } }) } }
  const r = await changeMemberRole({ ...c, env: bindings } as unknown as Parameters<typeof changeMemberRole>[0])
  return { status: r.status, body: await r.json(), told }
}
/** An Admin's load of the Tools list: the sync, then the retry. */
async function load(): Promise<void> {
  const synced = await stores.toolConnections.sync({ hub, requestId: uniq(), now: () => T + 1, log: () => {} })
  if (!synced.ok) throw new Error('the sync failed')
  const { c } = ctx(stores, personPrincipal(boss, 'admin'), { path: '/api/tools', nowMs: T })
  const env = { HUB_CONNECT: hub, BRAND_AGENT: { getByName: () => ({ actionChanged: async () => {} }) } }
  await removeLeftConnections({ ...c, env } as unknown as Parameters<typeof removeLeftConnections>[0], synced.listed.map(l => l.hub), synced.unreadable)
}
const mark = async (ids: string[]) => {
  const now = (await stores.settings.list('brand', 'brand')).find(r => r.key === MEMBERS_APPROVE_SETTING)
  expect(await stores.settings.write({ owner: 'brand', scope: 'brand', key: MEMBERS_APPROVE_SETTING, value: ids.join('\n'), ifRev: now?.rev ?? 0 }, { actorId: boss, requestId: uniq(), nowMs: T })).toHaveProperty('ok')
}

describe('making an Admin a Member removes their own connections', () => {
  it('theirs goes and its cards are withdrawn, never handed over; a team tool stays, its card with the Admins; no one else\'s is touched', async () => {
    const [waiting, approved, onTeam, elsewhere] = [await card(own, ada), await card(own, ada, 'approved'), await card(team, ada), await card(others, boss)]
    const since = await lastLineId(db)
    const r = await roleTo('member')
    expect(r).toMatchObject({ status: 200, body: { id: ada, role: 'member' } })
    expect(removes).toEqual([own])
    expect(await removedMark(own)).toBe('removed')
    expect(await linesFor(since, own)).toEqual([['connection.removed', boss, { accountId: own, revoked: true }]])
    for (const id of [waiting, approved]) expect(await cardNow(id)).toEqual(WITHDRAWN)
    expect(r.told.sort()).toEqual([waiting, approved].sort())
    expect((await linesSince(db, since)).filter(l => l.action === 'action.handed_over').map(l => l.target_id)).toEqual([onTeam])
    expect(await cardNow(onTeam)).toMatchObject({ state: 'waiting', approver_kind: 'admins' })
    expect(await cardNow(elsewhere)).toMatchObject({ state: 'waiting', approver_kind: 'person' })
    for (const id of [team, others]) expect(await removedMark(id)).toBeNull()
  })

  it('an Admin who demotes themselves, the tool marked "Members can use changes": the removal still finishes', async () => {
    await mark([own])
    const before = await card(own, ada)
    let between = ''
    // A card asked for after the role changed and before the hub's remove answered.
    const slow: Hub = { ...hub, removeConnection: async (scope, req) => { between = await card(own, ada); return hub.removeConnection(scope, req) } }
    const since = await lastLineId(db)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await roleTo('member', { by: ada, hub: slow })).status).toBe(200)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connection_mark_left', accountId: own, why: 'forbidden' }))
    warn.mockRestore()
    expect(await removedMark(own)).toBe('removed')
    for (const id of [before, between]) expect(await cardNow(id)).toEqual(WITHDRAWN)
    expect(await linesFor(since, own)).toEqual([['connection.removed', ada, { accountId: own, revoked: true }]])
    await mark([])
  })

  it.each([
    ['remove it', { removeConnection: down }, 'owned_connection_left'],
    ['list them', { listConnections: down }, 'owned_connections_left'],
  ] as const)('a hub that can\'t %s: the card is withdrawn all the same, it is logged as an error, and the next Admin load finishes it', async (_what, broken, event) => {
    const waiting = await card(own, ada)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await roleTo('member', { hub: { ...hub, ...broken } })).status).toBe(200)
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event, memberId: ada }))
    err.mockRestore()
    expect(held.has(own)).toBe(true)
    expect(await cardNow(waiting)).toEqual(WITHDRAWN)
    const since = await lastLineId(db)
    await load()
    expect(removes).toEqual([own])
    expect(await linesFor(since, own)).toEqual([['connection.removed', boss, { accountId: own, revoked: true, retry: true }]])
  })

  it.each(['the hub\'s index entry stays', 'the product\'s own write fails'] as const)('a removal that stops after the hub let the connection go (%s): the next Admin load finishes it once, with its one line', async what => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const removed = stores.toolConnections.removed
    const half: Hub = what === 'the product\'s own write fails' ? hub : { ...hub, removeConnection: async (scope, req) => { await hub.removeConnection(scope, req); return down() } }
    if (half === hub) stores.toolConnections.removed = async () => { throw new Error('D1 fell over') }
    try {
      expect((await roleTo('member', { hub: half })).status).toBe(200)
    } finally {
      stores.toolConnections.removed = removed
    }
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connection_left', memberId: ada }))
    err.mockRestore()
    expect(held.has(own)).toBe(false)
    const late = await card(own, ada)
    const since = await lastLineId(db)
    // The load's sync first: the hub lists the connection no more, so the copy says absent.
    await load()
    expect(await removedMark(own)).toBe('removed')
    expect(await cardNow(late)).toEqual(WITHDRAWN)
    expect(removes).toEqual([own, own])
    await load()
    expect(removes).toEqual([own, own])
    expect(await linesFor(since, own)).toEqual([['connection.removed', boss, { accountId: own, revoked: true, retry: true }]])
    for (const id of [team, others]) expect(await removedMark(id)).toBeNull()
  })

  it('a copy that doesn\'t know the owner yet: the card ends when the hub removes the connection', async () => {
    await db.prepare('UPDATE tool_connections SET owner = NULL, owner_known = 0 WHERE account_id = ?').bind(own).run()
    const waiting = await card(own, ada)
    expect((await roleTo('member')).status).toBe(200)
    expect(removes).toEqual([own])
    expect(await cardNow(waiting)).toMatchObject({ state: 'withdrawn' })
  })

  /** A second connection of Ada's own, so the run has two removals. */
  async function second(): Promise<string> {
    const slug = uniq()
    const id = `mcp:${slug}`
    held.set(id, { ...held.get(own)!, accountId: id, slug })
    expect(await stores.toolConnections.sync({ hub, requestId: uniq(), now: () => T, log: () => {} })).toMatchObject({ ok: true })
    return id
  }
  /** The hub, with `between` run as the first removal is under way. */
  const during = (between: () => Promise<unknown>): Hub => {
    let first = true
    return { ...hub, removeConnection: async (scope, req) => {
      if (first) { first = false; await between() }
      return hub.removeConnection(scope, req)
    } }
  }
  const setRole = (id: string, role: 'admin' | 'member') => db.prepare('UPDATE members SET role = ? WHERE id = ?').bind(role, id).run()

  it('an Admin who stops being one between two removals is refused the second, which the next Admin load finishes', async () => {
    const other = await second()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const k = uniq()
    const third = await person(stores, { email: `${k}@example.test`, subject: k, role: 'admin' })
    expect((await roleTo('member', { by: third, hub: during(() => setRole(third, 'member')) })).status).toBe(200)
    expect(removes).toHaveLength(1)
    expect(held.size).toBe(3)
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connections_left', memberId: ada, code: 'actor_not_admin' }))
    err.mockRestore()
    await load()
    expect([...removes].sort()).toEqual([own, other].sort())
  })

  it('an owner made an Admin again between two removals keeps the second', async () => {
    const other = await second()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await roleTo('member', { hub: during(() => setRole(ada, 'admin')) })).status).toBe(200)
    expect(removes).toHaveLength(1)
    const kept = removes[0] === own ? other : own
    expect(held.has(kept)).toBe(true)
    expect(await removedMark(kept)).toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connections_kept', memberId: ada, why: 'owner_admin_again' }))
    warn.mockRestore()
  })

  it('an Admin who demotes themselves finishes both removals', async () => {
    const other = await second()
    expect((await roleTo('member', { by: ada })).status).toBe(200)
    expect([...removes].sort()).toEqual([own, other].sort())
  })

  it('a refused demotion, a role they already have and a promotion remove nothing', async () => {
    const waiting = await card(own, ada)
    expect((await roleTo('member', { ifRev: 99 })).status).toBe(409)
    expect((await roleTo('admin')).status).toBe(200)
    const k = uniq()
    const member = await person(stores, { email: `${k}@example.test`, subject: k, role: 'member' })
    expect((await roleTo('member', { id: member })).status).toBe(200)
    expect((await roleTo('admin', { id: member })).status).toBe(200)
    expect(removes).toEqual([])
    expect(await cardNow(waiting)).toMatchObject({ state: 'waiting', approver_kind: 'person' })
  })
})
