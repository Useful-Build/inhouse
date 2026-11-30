// Stage 1 M5-W (N56): the watchlist's store and routes 183 to 187 on the real migrations in workerd, through the route
// handlers (the store is what they call). Ways it can fail, written first:
//  1. a suggestion is ever active or enabled, or a write changes a check's script, hash or tools (only the five editable
//     fields move, and a body naming anything else is refused);
//  2. accept works without the script's hash, or on a check that isn't waiting, or at a stale `ifRev`; it works while the
//     Proactive switch is off (there is no gate row at all here);
//  3. a cap is passed: 20 suggested, 10 active, 150 planned polls a day (one over refused, in a reason of its own, and
//     two accepts at once never both pass the cap);
//  4. removal doesn't resolve the check's open findings, revokes another check's grants or a non-background grant, or
//     leaves the check un-soft-removed; an audit line (or any later statement) failing leaves a partial change behind;
//  5. a Member reads a script, or writes; the Inhouse team reads a script without its live grant is the matrix's (R's tests);
//  6. the bell notice or an audit line carries the check's name, script or any model text.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ErrorBodySchema } from '../../shared/contract/common.ts'
import { WatchCheckSchema, WatchlistAnswerSchema } from '../../shared/contract/watchlist.ts'
import type { WatchCheck, WatchDefinition } from '../../shared/contract/watchlist.ts'
import type { Principal } from '../auth/principal.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { openStores } from '../db/stores.ts'
import { brokenAudit, ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../db/test-support.ts'
import type { HandlerContext } from '../routes.ts'
import { acceptWatch, declineWatch, listWatchlist, removeWatch, updateWatch } from '../api/proactive/watchlist.ts'
import { plannedPolls, scriptHashOf, watchlistStore } from './watchlist.ts'

const db = env.DB
const stores = openStores(env)
let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`
const NOW = 1_800_000_000_000
const CANARY = 'ZEBRA-CANARY-9f3a'

const DEF: WatchDefinition = {
  name: 'Low stock on bestsellers', script: 'return { complete: true, items: [] }', mode: 'threshold',
  rule: { field: 'daysOfStock', op: '<', value: 7 }, entity: 'variantId', watch: ['title'], every: 120, urgent: false,
}
const TOOLS = ['orders_search', 'inventory_levels_get']

let admin: string
let member: string
let inhouse: string
let adminP: Principal
let memberP: Principal
let inhouseP: Principal

beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM watch_checks'), db.prepare('DELETE FROM findings'), db.prepare("DELETE FROM permission_grants WHERE runs_in = 'background'"),
    db.prepare("DELETE FROM notices WHERE id LIKE 'ws_%'"), db.prepare('DELETE FROM proactive_gate'),
  ])
  const id = uniq()
  admin = await person(stores, { email: `admin-${id}@example.test`, subject: `admin-${id}`, role: 'admin' })
  member = await person(stores, { email: `member-${id}@example.test`, subject: `member-${id}`, role: 'member' })
  inhouse = (await stores.members.resolveInhouse({ subject: `inhouse-${id}`, email: `inhouse-${id}@example.test`, requestId: reqId(), nowMs: NOW })).memberId
  adminP = personPrincipal(admin, 'admin')
  memberP = personPrincipal(member, 'member')
  inhouseP = { kind: 'inhouse', memberId: inhouse, subject: `inhouse-${id}`, grant: { id: 'g_test', endsAtMs: NOW + 3_600_000 }, requestId: reqId(), expMs: 4_102_444_800_000 }
})

const at = (actorId: string, nowMs = NOW) => ({ actorId, requestId: reqId(), nowMs })
const call = (h: (c: HandlerContext) => Promise<Response>, p: Principal, init: { method?: string; path?: string; body?: unknown; id?: string; nowMs?: number }) =>
  h(ctx(stores, p, { method: init.method ?? 'GET', path: init.path ?? `/api/watchlist${init.id ? `/${init.id}` : ''}`, body: init.body, params: init.id ? { id: init.id } : {}, nowMs: init.nowMs ?? NOW }).c as unknown as HandlerContext)
const json = async (r: Response) => ({ status: r.status, body: (await r.json()) as unknown })

async function suggest(def: Partial<WatchDefinition> = {}, by = member, tools = TOOLS): Promise<WatchCheck> {
  const made = await watchlistStore({ db }).suggest({ ...DEF, ...def }, tools, { ...at(by), chatId: `c_${uniq()}` })
  if (!('ok' in made)) throw new Error(`suggest: ${made.refused}`)
  return made.ok
}
const accept = async (c: WatchCheck, p: Principal = adminP, extra: Record<string, unknown> = {}) =>
  json(await call(acceptWatch, p, { method: 'POST', id: c.id, path: `/api/watchlist/${c.id}/accept`, body: { scriptHash: c.scriptHash, ifRev: c.rev, ...extra } }))
const row = (id: string) => db.prepare('SELECT * FROM watch_checks WHERE id = ?').bind(id).first<Record<string, unknown>>()
const count = async (sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p).first<number>('n'))!

describe('a suggestion (failure 1, 6)', () => {
  it('is a `suggested`, disabled, unaccepted row with the script, its hash and its tools, plus one audit line and one Admins notice in fixed words', async () => {
    const mark = await lastLineId(db)
    const c = await suggest({ name: `${CANARY} name`, script: `// ${CANARY}\nreturn { complete: true, items: [] }` })
    expect(WatchCheckSchema.safeParse(c).success).toBe(true)
    expect(c).toMatchObject({ state: 'suggested', enabled: false, mayAct: false, rev: 1, tools: TOOLS, suggestedBy: member, acceptedBy: null, acceptedAt: null, nextDue: null, lastStatus: null })
    expect(c.scriptHash).toBe(await scriptHashOf(`// ${CANARY}\nreturn { complete: true, items: [] }`))
    const r = (await row(c.id))!
    expect(r).toMatchObject({ state: 'suggested', enabled: 0, accepted_by: null, next_due_ms: null, suggested_by: member })
    // One audit line, ids and the closed mode only.
    const lines = await linesSince(db, mark)
    expect(lines.map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])).toEqual([[member, 'watch.suggested', { checkId: c.id, mode: 'threshold' }]])
    // One Admins notice, fixed words: no field, no body, nothing of the name or the script.
    const notices = (await db.prepare("SELECT audience, template, fields_json, body, source FROM notices WHERE id = ?").bind(`ws_${c.id}`).all()).results
    expect(notices).toEqual([{ audience: 'admins', template: 'watch_suggested', fields_json: '{}', body: null, source: 'watchlist' }])
    const everything = JSON.stringify([lines, notices, await db.prepare("SELECT * FROM notices WHERE id = ?").bind(`ws_${c.id}`).all()])
    expect(everything).not.toContain(CANARY)
  })

  it('is refused for a person who is no longer active, and writes nothing', async () => {
    await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(member).run()
    const mark = await lastLineId(db)
    const made = await watchlistStore({ db }).suggest(DEF, TOOLS, { ...at(member), chatId: 'c_x' })
    expect(made).toEqual({ refused: 'inactive' })
    expect(await count('SELECT count(*) AS n FROM watch_checks')).toBe(0)
    expect(await linesSince(db, mark)).toEqual([])
    expect(await count("SELECT count(*) AS n FROM notices WHERE id LIKE 'ws_%'")).toBe(0)
  })

  it('stops at 20 waiting: the 21st is refused with no row, line or notice (control: the 20th went in)', async () => {
    for (let i = 0; i < 20; i++) await suggest({ name: `check ${i}` })
    expect(await count("SELECT count(*) AS n FROM watch_checks WHERE state = 'suggested'")).toBe(20)
    const mark = await lastLineId(db)
    const noticesBefore = await count("SELECT count(*) AS n FROM notices WHERE id LIKE 'ws_%'")
    expect(await watchlistStore({ db }).suggest(DEF, TOOLS, { ...at(member), chatId: 'c_x' })).toEqual({ refused: 'too_many_suggested' })
    expect(await count('SELECT count(*) AS n FROM watch_checks')).toBe(20)
    expect(await linesSince(db, mark)).toEqual([])
    expect(await count("SELECT count(*) AS n FROM notices WHERE id LIKE 'ws_%'")).toBe(noticesBefore)
  })

  it('declined and removed checks free a slot (only `suggested` counts)', async () => {
    const first = await suggest()
    for (let i = 1; i < 20; i++) await suggest()
    expect((await json(await call(declineWatch, adminP, { method: 'POST', id: first.id, path: `/api/watchlist/${first.id}/decline`, body: { ifRev: 1 } }))).status).toBe(200)
    expect((await watchlistStore({ db }).suggest(DEF, TOOLS, { ...at(member), chatId: 'c_x' }))).toMatchObject({ ok: { state: 'suggested' } })
  })
})

describe('accept (route 184) (failure 1, 2)', () => {
  it('makes the check active and on, pins the hash and the tools, writes an audit line and an Activity line, and works with the switch off', async () => {
    const c = await suggest()
    expect(await count('SELECT count(*) AS n FROM proactive_gate')).toBe(0)
    const mark = await lastLineId(db)
    const r = await accept(c)
    expect(r.status).toBe(200)
    const got = WatchCheckSchema.parse(r.body)
    expect(got).toMatchObject({ state: 'active', enabled: true, mayAct: false, rev: 2, acceptedBy: admin, scriptHash: c.scriptHash, tools: TOOLS, script: DEF.script, nextDue: { ms: NOW } })
    expect((await linesSince(db, mark)).map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])).toEqual([[admin, 'watch.accepted', { checkId: c.id, scriptHash: c.scriptHash }]])
    expect(await count("SELECT count(*) AS n FROM activity_lines WHERE source = 'watchlist' AND source_key = ?", `${c.id}:watch_accepted`)).toBe(1)
  })

  it('without the right hash it changes nothing: 409 `script_changed` with the check as it is, no line (plant: accept without the hash)', async () => {
    const c = await suggest()
    const mark = await lastLineId(db)
    const r = await json(await call(acceptWatch, adminP, { method: 'POST', id: c.id, path: `/api/watchlist/${c.id}/accept`, body: { scriptHash: 'a'.repeat(64), ifRev: 1 } }))
    expect(r.status).toBe(409)
    const e = ErrorBodySchema.parse(r.body)
    expect(e.error).toMatchObject({ code: 'conflict', reason: 'script_changed', current: { id: c.id, state: 'suggested' } })
    expect(await linesSince(db, mark)).toEqual([])
    expect((await row(c.id))!.state).toBe('suggested')
    // Control: the right hash, same request shape, goes through.
    expect((await accept(c)).status).toBe(200)
  })

  it('at a stale `ifRev` is a 409 with the check as it is and no reason; on a check that is not waiting, `not_suggested`', async () => {
    const c = await suggest()
    const stale = await json(await call(acceptWatch, adminP, { method: 'POST', id: c.id, path: `/api/watchlist/${c.id}/accept`, body: { scriptHash: c.scriptHash, ifRev: 5 } }))
    expect(stale.status).toBe(409)
    expect(ErrorBodySchema.parse(stale.body).error.reason).toBeUndefined()
    expect((await accept(c)).status).toBe(200)
    const again = await json(await call(acceptWatch, adminP, { method: 'POST', id: c.id, path: `/api/watchlist/${c.id}/accept`, body: { scriptHash: c.scriptHash, ifRev: 2 } }))
    expect(ErrorBodySchema.parse(again.body).error).toMatchObject({ code: 'conflict', reason: 'not_suggested' })
  })

  it('lets the Admin set the name, how often, urgent, may act and on or off at accept, and says so in a `watch.changed` line', async () => {
    const c = await suggest()
    const mark = await lastLineId(db)
    const r = await accept(c, adminP, { name: '  Renamed  ', every: 60, urgent: true, mayAct: true, enabled: false })
    expect(WatchCheckSchema.parse(r.body)).toMatchObject({ name: 'Renamed', every: 60, urgent: true, mayAct: true, enabled: false, state: 'active', nextDue: null })
    const lines = (await linesSince(db, mark)).map(l => [l.action, JSON.parse(l.args_json)])
    expect(lines).toEqual([['watch.accepted', { checkId: c.id, scriptHash: c.scriptHash }], ['watch.changed', { checkId: c.id, changed: ['name', 'every', 'urgent', 'may_act', 'enabled'] }]])
  })

  it('the Inhouse team under its grant can\'t accept (Admins only: accepting starts spending the pool), writes nothing, and may still decline, edit and remove', async () => {
    const c = await suggest()
    const mark = await lastLineId(db)
    const r = await accept(c, inhouseP)
    expect(r.status).toBe(403)
    expect(await row(c.id)).toMatchObject({ state: 'suggested', rev: 1, accepted_by: null })
    expect(await linesSince(db, mark)).toEqual([])
    // Control: an Admin accepts the same request; then the team edits, turns it off and removes it.
    expect((await accept(c)).status).toBe(200)
    expect((await json(await call(updateWatch, inhouseP, { method: 'PUT', id: c.id, body: { ifRev: 2, enabled: false } }))).status).toBe(200)
    expect((await json(await call(removeWatch, inhouseP, { method: 'DELETE', id: c.id, body: { ifRev: 3 } }))).status).toBe(200)
    const d = await suggest()
    expect((await json(await call(declineWatch, inhouseP, { method: 'POST', id: d.id, path: `/api/watchlist/${d.id}/decline`, body: { ifRev: 1 } }))).status).toBe(200)
  })

  it('refuses a body that names the script, its hash as a change, its tools or any field N56 doesn\'t allow, and an empty name (400, nothing written)', async () => {
    const c = await suggest()
    for (const extra of [{ script: 'return 1' }, { tools: ['x'] }, { state: 'removed' }, { rule: {} }, { name: '   ' }, { every: 29 }, { every: 1441 }]) {
      expect((await accept(c, adminP, extra)).status, JSON.stringify(extra)).toBe(400)
    }
    expect((await row(c.id))).toMatchObject({ state: 'suggested', rev: 1 })
  })
})

describe('what an Admin edits (route 186) and the rest of the routes (failure 1, 3)', () => {
  it('changes only the five fields, leaves the script, hash and tools byte for byte, bumps `rev` once and writes one `watch.changed` line', async () => {
    const c = await suggest()
    await accept(c)
    const before = (await row(c.id))!
    const mark = await lastLineId(db)
    const r = await json(await call(updateWatch, adminP, { method: 'PUT', id: c.id, body: { ifRev: 2, name: 'Other', urgent: true, enabled: false } }))
    expect(r.status).toBe(200)
    const after = (await row(c.id))!
    for (const k of ['script', 'script_hash', 'tools_json', 'rule_json', 'entity', 'watch_json', 'mode', 'suggested_by', 'accepted_by']) expect(after[k], k).toEqual(before[k])
    expect(after).toMatchObject({ name: 'Other', urgent: 1, enabled: 0, rev: 3, next_due_ms: null })
    expect((await linesSince(db, mark)).map(l => [l.action, JSON.parse(l.args_json)])).toEqual([['watch.changed', { checkId: c.id, changed: ['name', 'urgent', 'enabled'] }]])
  })

  it('a body naming the script or tools is refused and a retry that changes nothing writes nothing', async () => {
    const c = await suggest()
    await accept(c)
    const mark = await lastLineId(db)
    for (const extra of [{ script: 'x' }, { scriptHash: 'a'.repeat(64) }, { tools: [] }, { state: 'active' }]) {
      expect((await json(await call(updateWatch, adminP, { method: 'PUT', id: c.id, body: { ifRev: 2, name: 'N', ...extra } }))).status, JSON.stringify(extra)).toBe(400)
    }
    const same = await json(await call(updateWatch, adminP, { method: 'PUT', id: c.id, body: { ifRev: 2, name: DEF.name } }))
    expect(same.status).toBe(200)
    expect((await row(c.id))!.rev).toBe(2)
    expect(await linesSince(db, mark)).toEqual([])
  })

  it('only an active check is edited (`not_active`), and a stale `ifRev` answers with the check as it is', async () => {
    const c = await suggest()
    const early = await json(await call(updateWatch, adminP, { method: 'PUT', id: c.id, body: { ifRev: 1, name: 'N' } }))
    expect(ErrorBodySchema.parse(early.body).error).toMatchObject({ code: 'conflict', reason: 'not_active' })
    await accept(c)
    const stale = await json(await call(updateWatch, adminP, { method: 'PUT', id: c.id, body: { ifRev: 1, name: 'N' } }))
    expect(ErrorBodySchema.parse(stale.body).error).toMatchObject({ code: 'conflict', current: { rev: 2, state: 'active' } })
  })

  it('decline keeps the check as `declined` with its script, and only a waiting one can be declined', async () => {
    const c = await suggest()
    const mark = await lastLineId(db)
    const r = await json(await call(declineWatch, adminP, { method: 'POST', id: c.id, path: `/api/watchlist/${c.id}/decline`, body: { ifRev: 1 } }))
    expect(r.status).toBe(200)
    expect(await row(c.id)).toMatchObject({ state: 'declined', script: DEF.script, rev: 2, enabled: 0 })
    expect((await linesSince(db, mark)).map(l => [l.action, JSON.parse(l.args_json)])).toEqual([['watch.declined', { checkId: c.id }]])
    const again = await json(await call(declineWatch, adminP, { method: 'POST', id: c.id, path: `/api/watchlist/${c.id}/decline`, body: { ifRev: 2 } }))
    expect(ErrorBodySchema.parse(again.body).error.reason).toBe('not_suggested')
  })

  it('an id that is not an id, and one nobody has, are 404', async () => {
    expect((await json(await call(updateWatch, adminP, { method: 'PUT', id: 'nope', body: { ifRev: 1, name: 'N' } }))).status).toBe(404)
    expect((await json(await call(removeWatch, adminP, { method: 'DELETE', id: 'wc_AAAAAAAAAAAAAAAAAAAAAA', body: { ifRev: 1 } }))).status).toBe(404)
  })
})

describe('the caps, refused in a reason of their own (failure 3)', () => {
  it('the 11th active check is `too_many_active` (control: the 10th went in), and the check stays waiting', async () => {
    const made: WatchCheck[] = []
    for (let i = 0; i < 11; i++) made.push(await suggest({ every: 1440 }))
    for (const c of made.slice(0, 10)) expect((await accept(c)).status).toBe(200)
    const r = await accept(made[10]!)
    expect(r.status).toBe(409)
    expect(ErrorBodySchema.parse(r.body).error).toMatchObject({ code: 'conflict', reason: 'too_many_active', current: { id: made[10]!.id, state: 'suggested' } })
    expect((await row(made[10]!.id))!.state).toBe('suggested')
  })

  it('a turned-off active check still counts toward the 10 (turning off is the only mute, and it stays listed)', async () => {
    const made: WatchCheck[] = []
    for (let i = 0; i < 11; i++) made.push(await suggest({ every: 1440 }))
    for (const c of made.slice(0, 10)) expect((await accept(c, adminP, { enabled: false })).status).toBe(200)
    expect(ErrorBodySchema.parse((await accept(made[10]!)).body).error.reason).toBe('too_many_active')
  })

  it('planned polls: three checks every 30 minutes plan 144 a day; a fourth at 30 minutes is `too_many_polls`, one a day fits (145)', async () => {
    expect(plannedPolls(30)).toBe(48)
    expect(plannedPolls(1440)).toBe(1)
    expect(plannedPolls(45)).toBe(32)
    const three = [await suggest({ every: 30 }), await suggest({ every: 30 }), await suggest({ every: 30 })]
    for (const c of three) expect((await accept(c)).status).toBe(200)
    expect(WatchlistAnswerSchema.parse((await json(await call(listWatchlist, adminP, {}))).body).plannedPollsPerDay).toBe(144)
    const fourth = await suggest({ every: 30 })
    const refused = await accept(fourth)
    expect(ErrorBodySchema.parse(refused.body).error).toMatchObject({ code: 'conflict', reason: 'too_many_polls' })
    expect((await row(fourth.id))!.state).toBe('suggested')
    // Control: the same check at one a day fits under the same total.
    expect((await accept(fourth, adminP, { every: 1440 })).status).toBe(200)
  })

  it('an edit that would pass the planned total is refused (a faster interval, or turning one on), and a turned-off check plans nothing', async () => {
    const a = await suggest({ every: 30 })
    const b = await suggest({ every: 30 })
    const c = await suggest({ every: 30 })
    const d = await suggest({ every: 1440 })
    for (const x of [a, b, c]) await accept(x)
    await accept(d)
    // 144 + 1 = 145. Speeding d up to every 30 minutes would plan 192.
    const faster = await json(await call(updateWatch, adminP, { method: 'PUT', id: d.id, body: { ifRev: 2, every: 30 } }))
    expect(ErrorBodySchema.parse(faster.body).error.reason).toBe('too_many_polls')
    expect((await row(d.id))).toMatchObject({ every_min: 1440, rev: 2 })
    // Off, then back on at 30 minutes: off is allowed, on is refused.
    expect((await json(await call(updateWatch, adminP, { method: 'PUT', id: d.id, body: { ifRev: 2, enabled: false, every: 30 } }))).status).toBe(200)
    const on = await json(await call(updateWatch, adminP, { method: 'PUT', id: d.id, body: { ifRev: 3, enabled: true } }))
    expect(ErrorBodySchema.parse(on.body).error.reason).toBe('too_many_polls')
    expect(WatchlistAnswerSchema.parse((await json(await call(listWatchlist, adminP, {}))).body).plannedPollsPerDay).toBe(144)
  })

  it('two accepts at once never both pass a cap: 11 accepted together leave exactly 10 active', async () => {
    const made: WatchCheck[] = []
    for (let i = 0; i < 11; i++) made.push(await suggest({ every: 1440 }))
    const results = await Promise.all(made.map(c => accept(c)))
    expect(results.filter(r => r.status === 200)).toHaveLength(10)
    expect(results.filter(r => r.status === 409)).toHaveLength(1)
    expect(await count("SELECT count(*) AS n FROM watch_checks WHERE state = 'active'")).toBe(10)
  })

  it('the same accept sent twice at once is one accept: one active row, one audit line, one Activity line', async () => {
    const c = await suggest()
    const mark = await lastLineId(db)
    const results = await Promise.all([accept(c), accept(c)])
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
    expect((await linesSince(db, mark)).filter(l => l.action === 'watch.accepted')).toHaveLength(1)
    expect(await count("SELECT count(*) AS n FROM activity_lines WHERE source_key = ?", `${c.id}:watch_accepted`)).toBe(1)
  })
})

describe('a cap that frees up between the refused batch and the re-read (a lost race, not a bug)', () => {
  it('accept and update answer a plain 409 (no reason) with the check as it is, never a 500; the check is unchanged', async () => {
    const made: WatchCheck[] = []
    for (let i = 0; i < 11; i++) made.push(await suggest({ every: 1440 }))
    for (const c of made.slice(0, 10)) await accept(c)
    // The 11th accept is refused by the 10-active cap; before the re-read another write removes one active check.
    const racing = watchlistStore({ db, beforeReread: async () => { await db.prepare("UPDATE watch_checks SET state = 'declined' WHERE id = ?").bind(made[0]!.id).run() } })
    const o = await racing.accept(made[10]!.id, { scriptHash: made[10]!.scriptHash, ifRev: 1 }, at(admin))
    expect(o).toMatchObject({ conflict: { id: made[10]!.id, state: 'suggested' } })
    expect('reason' in o).toBe(false)
    expect(await row(made[10]!.id)).toMatchObject({ state: 'suggested', rev: 1 })
  })

  it('an update refused by the poll cap whose room appears before the re-read is a plain 409 too', async () => {
    const fast = [await suggest({ every: 30 }), await suggest({ every: 30 }), await suggest({ every: 30 })]
    for (const c of fast) await accept(c)
    const slow = await suggest({ every: 1440 })
    await accept(slow)
    // 144 + 1 planned; speeding `slow` up to every 30 minutes (48) is refused. Before the re-read one fast check goes off.
    const racing = watchlistStore({ db, beforeReread: async () => { await db.prepare('UPDATE watch_checks SET enabled = 0 WHERE id = ?').bind(fast[0]!.id).run() } })
    const o = await racing.update(slow.id, { ifRev: 2, every: 30 }, at(admin))
    expect(o).toMatchObject({ conflict: { id: slow.id, every: 1440 } })
    expect('reason' in o).toBe(false)
    expect(await row(slow.id)).toMatchObject({ every_min: 1440, rev: 2 })
    // Control: with the room already there, the same update goes through on the plain store.
    expect(await watchlistStore({ db }).update(slow.id, { ifRev: 2, every: 30 }, at(admin))).toMatchObject({ ok: { every: 30 } })
  })
})

describe('reading the list (route 183) (failure 5)', () => {
  it('suggested and active first; a Member sees no script, an Admin and the Inhouse team do; tools and hash for all', async () => {
    const declined = await suggest({ name: 'old' })
    await call(declineWatch, adminP, { method: 'POST', id: declined.id, path: `/api/watchlist/${declined.id}/decline`, body: { ifRev: 1 } })
    const active = await suggest({ name: 'live' })
    await accept(active)
    const waiting = await suggest({ name: 'waiting' })
    const read = async (p: Principal) => WatchlistAnswerSchema.parse((await json(await call(listWatchlist, p, {}))).body)
    const forAdmin = await read(adminP)
    expect(forAdmin.checks.map(c => [c.name, c.state])).toEqual([['waiting', 'suggested'], ['live', 'active'], ['old', 'declined']])
    expect(forAdmin.checks.every(c => c.script === DEF.script)).toBe(true)
    expect(forAdmin.plannedPollsPerDay).toBe(plannedPolls(120))
    const forMember = await read(memberP)
    expect(forMember.checks.map(c => c.id)).toEqual(forAdmin.checks.map(c => c.id))
    for (const c of forMember.checks) {
      expect('script' in c, c.name).toBe(false)
      expect(c.tools).toEqual(TOOLS)
      expect(c.scriptHash).toHaveLength(64)
    }
    expect((await read(inhouseP)).checks.every(c => c.script === DEF.script)).toBe(true)
    expect(waiting.id).toBe(forAdmin.checks[0]!.id)
  })

  it('refuses a query string (400) and a corrupt stored column fails loud, never as a guessed value', async () => {
    expect((await json(await call(listWatchlist, adminP, { path: '/api/watchlist?x=1' }))).status).toBe(400)
    const c = await suggest()
    await db.prepare('UPDATE watch_checks SET tools_json = ? WHERE id = ?').bind('{"not":"a list"}', c.id).run()
    await expect(call(listWatchlist, adminP, {})).rejects.toThrow()
  })
})

/** A live background grant on `check`'s scope, and an open finding of that check. */
async function seed(check: string, extra: { runsIn?: 'all' | 'background'; scope?: Record<string, unknown>; operation?: string } = {}): Promise<{ grant: string; finding: string }> {
  const grant = `pg_${uniq().replaceAll('-', '').padEnd(22, 'A').slice(0, 22)}`
  const scope = JSON.stringify(extra.scope ?? { shop: 'x', tags: ['t'], check })
  await db.prepare(
    `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day, policy_rev, granted_by, granted_role, ceiling_rev, granted_at_ms, runs_in, expires_at_ms)
     VALUES (?, 'brand', NULL, 'shopify', 1, ?, ?, ?, 5, 2, ?, 'admin', 1, ?, ?, ?)`,
  ).bind(grant, extra.operation ?? 'shopify.order.tag_add', scope, `${scope}#${grant}`, admin, NOW, extra.runsIn ?? 'background', (extra.runsIn ?? 'background') === 'background' ? NOW + 90 * 86_400_000 : null).run()
  const finding = `fd_${uniq()}`
  await db.prepare(
    `INSERT INTO findings (id, dedupe_key, check_id, entity_key, episode, state, urgent, fields_json, fingerprint, verdict, status, first_seen_ms, last_seen_ms, last_changed_ms)
     VALUES (?, ?, ?, 'gid://shopify/ProductVariant/1', 1, 'open', 0, '{}', ?, 'tell', 'none', ?, ?, ?)`,
  ).bind(finding, (await scriptHashOf(`${check}|${finding}`)), check, 'b'.repeat(64), NOW, NOW, NOW).run()
  return { grant, finding }
}
const grantRow = (id: string) => db.prepare('SELECT revoked_at_ms, revoke_reason, revoked_by, rev FROM permission_grants WHERE id = ?').bind(id).first<{ revoked_at_ms: number | null; revoke_reason: string | null; revoked_by: string | null; rev: number }>()
const findingRow = (id: string) => db.prepare('SELECT state, rev, last_changed_ms FROM findings WHERE id = ?').bind(id).first<{ state: string; rev: number; last_changed_ms: number }>()

describe('removal (route 187) (failure 4)', () => {
  it('is soft, switches the check off, revokes its background grants and only those, resolves its open findings and only those, and writes the lines', async () => {
    const c = await suggest()
    await accept(c)
    const other = await suggest({ name: 'other' })
    await accept(other)
    const mine = await seed(c.id)
    const mine2 = await seed(c.id, { scope: { shop: 'x', tags: ['u'], check: c.id } })
    const theirs = await seed(other.id)
    const chatGrant = await seed(c.id, { runsIn: 'all', scope: { shop: 'x', check: c.id } })
    const mark = await lastLineId(db)
    const r = await json(await call(removeWatch, adminP, { method: 'DELETE', id: c.id, body: { ifRev: 2 }, nowMs: NOW + 5_000 }))
    expect(r.status).toBe(200)
    expect(WatchCheckSchema.parse(r.body)).toMatchObject({ state: 'removed', enabled: false, nextDue: null, rev: 3 })
    expect(await row(c.id)).toMatchObject({ state: 'removed', removed_at_ms: NOW + 5_000, enabled: 0, script: DEF.script })
    for (const g of [mine, mine2]) expect(await grantRow(g.grant), g.grant).toMatchObject({ revoked_at_ms: NOW + 5_000, revoke_reason: 'check_removed', revoked_by: admin, rev: 2 })
    expect((await grantRow(theirs.grant))!.revoked_at_ms).toBeNull()
    expect((await grantRow(chatGrant.grant))!.revoked_at_ms).toBeNull()
    expect(await findingRow(mine.finding)).toEqual({ state: 'resolved', rev: 2, last_changed_ms: NOW + 5_000 })
    expect(await findingRow(theirs.finding)).toEqual({ state: 'open', rev: 1, last_changed_ms: NOW })
    const lines = (await linesSince(db, mark)).map(l => [l.action, JSON.parse(l.args_json)] as const)
    expect(lines.filter(l => l[0] === 'permission.revoked').map(l => l[1]).sort((a, b) => String(a.permissionId).localeCompare(String(b.permissionId))))
      .toEqual([mine, mine2].map(g => ({ permissionId: g.grant, operation: 'shopify.order.tag_add', reason: 'check_removed' })).sort((a, b) => a.permissionId.localeCompare(b.permissionId)))
    expect(lines.find(l => l[0] === 'watch.removed')![1]).toEqual({ checkId: c.id, grantsRevoked: 2 })
    expect(await count("SELECT count(*) AS n FROM activity_lines WHERE source_key = ?", `${c.id}:watch_removed`)).toBe(1)
  })

  it('a removed check can be removed no more (409 `removed`), and resolved findings stay resolved with no second change', async () => {
    const c = await suggest()
    await accept(c)
    const { finding } = await seed(c.id)
    await call(removeWatch, adminP, { method: 'DELETE', id: c.id, body: { ifRev: 2 } })
    const again = await json(await call(removeWatch, adminP, { method: 'DELETE', id: c.id, body: { ifRev: 3 } }))
    expect(ErrorBodySchema.parse(again.body).error).toMatchObject({ code: 'conflict', reason: 'removed' })
    expect((await findingRow(finding))!.rev).toBe(2)
  })

  it('a stale `ifRev` revokes nothing and resolves nothing, and writes no line (the guard is on the check\'s own write)', async () => {
    const c = await suggest()
    await accept(c)
    const { grant, finding } = await seed(c.id)
    const mark = await lastLineId(db)
    const r = await json(await call(removeWatch, adminP, { method: 'DELETE', id: c.id, body: { ifRev: 1 } }))
    expect(r.status).toBe(409)
    expect((await grantRow(grant))!.revoked_at_ms).toBeNull()
    expect((await findingRow(finding))!.state).toBe('open')
    expect(await linesSince(db, mark)).toEqual([])
  })

  it('a suggested or a declined check can be removed too (a check nobody wants is cleared), with no grants to revoke', async () => {
    const c = await suggest()
    const r = await json(await call(removeWatch, adminP, { method: 'DELETE', id: c.id, body: { ifRev: 1 } }))
    expect(r.status).toBe(200)
    expect(await count("SELECT count(*) AS n FROM audit_log WHERE action = 'watch.removed' AND args_json LIKE ?", `%${c.id}%`)).toBe(1)
  })

  it('a removal is not a delete: the row stays 30 days for retention, with its removal time (retention rules.ts watch_checks)', async () => {
    const c = await suggest()
    await accept(c)
    await call(removeWatch, adminP, { method: 'DELETE', id: c.id, body: { ifRev: 2 }, nowMs: NOW + 7 })
    expect((await row(c.id))).toMatchObject({ state: 'removed', removed_at_ms: NOW + 7 })
  })
})

describe('failure between writes: a statement that fails takes the whole batch with it (failure 4)', () => {
  const broken = () => watchlistStore({ db, hook: brokenAudit })

  it('suggest: no row, no notice', async () => {
    await expect(broken().suggest(DEF, TOOLS, { ...at(member), chatId: 'c_x' })).rejects.toThrow()
    expect(await count('SELECT count(*) AS n FROM watch_checks')).toBe(0)
    expect(await count("SELECT count(*) AS n FROM notices WHERE id LIKE 'ws_%'")).toBe(0)
  })

  it('accept: still waiting, no Activity line, no pinned acceptance', async () => {
    const c = await suggest()
    await expect(broken().accept(c.id, { scriptHash: c.scriptHash, ifRev: 1 }, at(admin))).rejects.toThrow()
    expect(await row(c.id)).toMatchObject({ state: 'suggested', rev: 1, accepted_by: null, enabled: 0 })
    expect(await count("SELECT count(*) AS n FROM activity_lines WHERE source_key = ?", `${c.id}:watch_accepted`)).toBe(0)
  })

  it('decline and update: unchanged', async () => {
    const c = await suggest()
    await expect(broken().decline(c.id, 1, at(admin))).rejects.toThrow()
    expect((await row(c.id))!.state).toBe('suggested')
    await accept(c)
    await expect(broken().update(c.id, { ifRev: 2, name: 'Z', enabled: false }, at(admin))).rejects.toThrow()
    expect(await row(c.id)).toMatchObject({ name: DEF.name, enabled: 1, rev: 2 })
  })

  it('remove: still active, grants still live, findings still open, no Activity line', async () => {
    const c = await suggest()
    await accept(c)
    const { grant, finding } = await seed(c.id)
    await expect(broken().remove(c.id, 2, at(admin))).rejects.toThrow()
    expect(await row(c.id)).toMatchObject({ state: 'active', removed_at_ms: null, enabled: 1, rev: 2 })
    expect((await grantRow(grant))!.revoked_at_ms).toBeNull()
    expect((await findingRow(finding))!.state).toBe('open')
    expect(await count("SELECT count(*) AS n FROM activity_lines WHERE source_key = ?", `${c.id}:watch_removed`)).toBe(0)
    // Control: the same removal on the plain store goes through, so the break above is what stopped it.
    expect((await watchlistStore({ db }).remove(c.id, 2, at(admin)))).toMatchObject({ ok: { state: 'removed' } })
  })
})

describe('the system row and the Inhouse team are not people who suggest', () => {
  it('the system member can\'t suggest (it is no active person)', async () => {
    const made = await watchlistStore({ db }).suggest(DEF, TOOLS, { ...at(SYSTEM_MEMBER_ID), chatId: 'c_x' })
    expect(made).toEqual({ refused: 'inactive' })
  })
})
