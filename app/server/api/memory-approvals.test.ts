// Routes 77 and 78 through the real request path (api.ts with the real matrix rows, stores and migrations; only sign-in
// is stood in for). Ways they can fail, written down first:
//  1. a Member reads the waiting list or approves;
//  2. the waiting list holds an active, forgotten or person fact, passes 200, or takes a query string;
//  3. approve takes a bad id, an unknown id or a person fact as anything but 404; a loose body (extra key, no ifRev)
//     isn't 400;
//  4. a stale rev applies, or a decision isn't the line route 45 answers (the fact, or conflict with `current`);
//  5. a service principal gets an answer from the waiting list;
//  6. route 188 calls a proposal waiting after it was decided, replaced or taken back, says who won wrongly, gives a Member
//     the words that wait, or answers for a person fact or a revision nothing waited at.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { memoryStore, newMemoryId } from '../mcp/tools/memory/store.ts'
import { routes } from '../routes.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const A = 'm_appr_route_a'
const ADMIN = 'm_appr_route_admin'

const person = (memberId: string, role: 'member' | 'admin'): Principal => ({ kind: 'person', memberId, role, subject: `s-${memberId}`, requestId: `req-${Math.random()}`, expMs: NOW + 600_000 })

function parts(principal: Principal): ApiParts {
  return { authenticate: async () => ({ principal }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }
}
const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
async function send(principal: Principal, method: 'GET' | 'PUT', path: string, body?: unknown) {
  const req = new Request(`http://brand.localhost:8787${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'http://brand.localhost:8787' } })
  const res = await api(parts(principal), req, env, ctx, 'req-test')
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const waiting = (p: Principal, query = '') => send(p, 'GET', `/api/memory/waiting${query}`)
const decide = (p: Principal, id: string, body: unknown) => send(p, 'PUT', `/api/memory/brand/${id}/approved`, body)
const row = (id: string) => db.prepare('SELECT status, rev FROM memories WHERE id = ?').bind(id).first<{ status: string; rev: number }>()
const keys = (r: { body: Record<string, unknown> }) => (r.body.facts as { key: string }[]).map(f => f.key)

const F = {
  team: 'mem_apprRouteTeamaaaaaaaaa',
  waitOld: 'mem_apprRouteWaitOldaaaaaa',
  waitNew: 'mem_apprRouteWaitNewaaaaaa',
  gone: 'mem_apprRouteGoneaaaaaaaaa',
  own: 'mem_apprRouteOwnaaaaaaaaaa',
  ownWaiting: 'mem_apprRouteOwnWaitaaaaaa',
}

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Ada', 1)").bind(A),
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Cy', 1)").bind(ADMIN),
  ])
})
beforeEach(async () => {
  await db.prepare('DELETE FROM memories').run()
  const fact = (id: string, scope: string, owner: string | null, text: string, status: string) =>
    db.prepare('INSERT INTO memories (id, scope, owner_id, text, status, created_by, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, 1, 1)').bind(id, scope, owner, text, status, owner ?? A)
  await db.batch([
    fact(F.team, 'brand', null, 'We restock on Fridays', 'active'),
    fact(F.waitOld, 'brand', null, 'Kestrel wants PDFs', 'waiting'),
    fact(F.gone, 'brand', null, 'Old cutoff was Thursday', 'forgotten'),
    fact(F.own, 'person', A, 'Ada likes tables sorted by date', 'active'),
    fact(F.ownWaiting, 'person', A, 'Ada waits on nothing', 'waiting'),
    fact(F.waitNew, 'brand', null, 'Ship gifts in the blue box', 'waiting'),
  ])
})

describe('route 77, GET /api/memory/waiting (failures 1, 2 and 5)', () => {
  it('a waiting text with a character nobody can see carries a note, for a new fact and for proposed words', async () => {
    await db.batch([
      db.prepare('UPDATE memories SET text = ? WHERE id = ?').bind('Ship gifts\u200B via help@brand.example', F.waitNew),
      db.prepare('UPDATE memories SET pending_text = ?, pending_by = ?, pending_at_ms = 2 WHERE id = ?').bind('We restock \u202Eon Mondays', A, F.team),
    ])
    const notes = Object.fromEntries(((await waiting(person(ADMIN, 'admin'))).body.facts as { key: string; note?: string }[]).map(f => [f.key, f.note]))
    const hidden = "Holds a character you can't see. Reject it and have it written again."
    expect(notes).toEqual({ [F.team]: hidden, [F.waitNew]: `Has contact details. Approve only if they are the business's own. ${hidden}`, [F.waitOld]: undefined })
  })
  it('an Admin sees the waiting team facts only, newest first, each a memory line with kind memory', async () => {
    const r = await waiting(person(ADMIN, 'admin'))
    expect(r.status).toBe(200)
    expect(keys(r)).not.toContain(F.ownWaiting)
    expect(r.body).toEqual({
      facts: [
        { kind: 'memory', key: F.waitNew, text: 'Ship gifts in the blue box', source: 'Ada told your Inhouse agent in a task', at: { iso: '1970-01-01T00:00:00.001Z', ms: 1 }, rev: 1, scope: 'brand', waiting: true },
        { kind: 'memory', key: F.waitOld, text: 'Kestrel wants PDFs', source: 'Ada told your Inhouse agent in a task', at: { iso: '1970-01-01T00:00:00.001Z', ms: 1 }, rev: 1, scope: 'brand', waiting: true },
      ],
    })
  })
  it('a Member is refused', async () => {
    expect(await waiting(person(A, 'member'))).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
  })
  it('a query string is invalid', async () => {
    expect(await waiting(person(ADMIN, 'admin'), '?limit=5')).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
  })
  it('at most 200', async () => {
    const stmts = Array.from({ length: 205 }, (_, i) => db.prepare("INSERT INTO memories (id, scope, text, status, created_by, created_at_ms, updated_at_ms) VALUES (?, 'brand', ?, 'waiting', ?, 1, 1)")
      .bind(`mem_apprMany${String(i).padStart(14, '0')}`, `Waiting ${i}`, A))
    await db.batch(stmts)
    const r = await waiting(person(ADMIN, 'admin'))
    expect(keys(r)).toHaveLength(200)
    expect(keys(r)[0]).toBe(`mem_apprMany${String(204).padStart(14, '0')}`)
  })
  it('a waiting team fact with contact details carries the admin review note', async () => {
    await db.prepare("INSERT INTO memories (id, scope, owner_id, text, status, created_by, created_at_ms, updated_at_ms) VALUES ('mem_apprContactaaaaaaaaa', 'brand', NULL, 'Support email is help@brand.example', 'waiting', ?, 1, 1)").bind(A).run()
    const r = await waiting(person(ADMIN, 'admin'))
    expect(r.status).toBe(200)
    const facts = r.body.facts as { key: string; note?: string }[]
    expect(facts.find(f => f.key === 'mem_apprContactaaaaaaaaa')?.note).toBe("Has contact details. Approve only if they are the business's own.")
    expect(facts.find(f => f.key === F.waitOld)?.note).toBeUndefined()
  })
  it('a service principal is refused by the matrix (the handler would throw, as route 43)', async () => {
    const svc: Principal = { kind: 'service', name: 'smoke', memberId: 'm_smoke', requestId: 'r' }
    expect(await waiting(svc)).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
  })
})

describe('a proposal beside the approved words, on both routes', () => {
  const propose = (text: string | null) => db.prepare('UPDATE memories SET pending_text = ?, pending_by = ?, pending_at_ms = 5, rev = 2 WHERE id = ?').bind(text, A, F.team).run()
  const team = async () => JSON.stringify((await send(person(A, 'member'), 'GET', '/api/memory')).body.team)
  const bodies = async () => (await db.prepare("SELECT audience_member_id AS to_id, body FROM notices WHERE template = 'memory_decided'").all()).results
  beforeEach(async () => { await db.batch([db.prepare('DELETE FROM notice_reads'), db.prepare('DELETE FROM notices')]) })

  it('the list shows the words that count, the new ones, who proposed them and when; the Memory page shows only the first', async () => {
    await db.prepare("UPDATE memories SET created_by = 'm_system' WHERE id = ?").bind(F.team).run()
    await propose('We restock on Mondays')
    const mine = ((await waiting(person(ADMIN, 'admin'))).body.facts as Record<string, unknown>[]).find(f => f.key === F.team)
    expect(mine).toEqual({ kind: 'memory', key: F.team, text: 'We restock on Fridays', proposed: 'We restock on Mondays', source: 'Ada told your Inhouse agent in a task', at: { iso: '1970-01-01T00:00:00.005Z', ms: 5 }, rev: 2, scope: 'brand', waiting: true })
    expect(await team()).toContain('We restock on Fridays')
    expect(await team()).not.toMatch(/Mondays|proposed|retiring|waiting/)
    await propose('Ask help@brand.example about restocks')
    expect(((await waiting(person(ADMIN, 'admin'))).body.facts as { key: string; note?: string }[]).find(f => f.key === F.team)?.note).toMatch(/^Has contact details/)
  })
  it('approved, the new words count; rejected, the old ones still do; whoever proposed it hears which', async () => {
    await propose('We restock on Mondays')
    expect(await decide(person(ADMIN, 'admin'), F.team, { approved: false, ifRev: 2, proposal: 'change' })).toMatchObject({ status: 200, body: { text: 'We restock on Fridays', rev: 3 } })
    expect(await team()).toContain('We restock on Fridays')
    expect(await bodies()).toEqual([{ to_id: A, body: 'Not approved: "We restock on Mondays". The team still uses: "We restock on Fridays"' }])
    await propose('We restock on Mondays')
    const yes = await decide(person(ADMIN, 'admin'), F.team, { approved: true, ifRev: 2, proposal: 'change' })
    expect(yes).toMatchObject({ status: 200, body: { text: 'We restock on Mondays' } })
    for (const k of ['proposed', 'retiring', 'waiting', 'forgotten']) expect(yes.body).not.toHaveProperty(k)
    expect(await team()).toContain('We restock on Mondays')
  })
  it('a retirement approved takes the fact off the page; a stale decision is a conflict that shows what waits now', async () => {
    await propose(null)
    expect(await decide(person(ADMIN, 'admin'), F.team, { approved: true, ifRev: 1, proposal: 'retire' })).toMatchObject({ status: 409, body: { error: { current: { text: 'We restock on Fridays', rev: 2, waiting: true, retiring: true } } } })
    expect(await team()).toContain('We restock on Fridays')
    expect(await decide(person(ADMIN, 'admin'), F.team, { approved: true, ifRev: 2, proposal: 'retire' })).toMatchObject({ status: 200, body: { forgotten: true } })
    expect(await team()).not.toContain('We restock on Fridays')
    expect(await bodies()).toEqual([{ to_id: A, body: 'Approved. The team no longer uses: "We restock on Fridays"' }])
  })
})

describe('a decision names what it was shown', () => {
  it.each([['new words', 'We restock on Mondays', 'change', 'retire'], ['a retirement', null, 'retire', 'change']] as const)('%s: only a decision on exactly that applies; one that says less or something else is a conflict with what waits', async (_what, text, right, wrong) => {
    await db.prepare('UPDATE memories SET pending_text = ?, pending_by = ?, pending_at_ms = 5, rev = 2 WHERE id = ?').bind(text, A, F.team).run()
    const current = { key: F.team, text: 'We restock on Fridays', rev: 2, waiting: true, ...(text === null ? { retiring: true } : { proposed: text }) }
    for (const approved of [true, false]) for (const body of [{ approved, ifRev: 2 }, { approved, ifRev: 2, proposal: wrong }]) {
      expect(await decide(person(ADMIN, 'admin'), F.team, body)).toMatchObject({ status: 409, body: { error: { code: 'conflict', current } } })
    }
    expect(await db.prepare('SELECT status, text, pending_text, rev FROM memories WHERE id = ?').bind(F.team).first()).toEqual({ status: 'active', text: 'We restock on Fridays', pending_text: text, rev: 2 })
    expect((await decide(person(ADMIN, 'admin'), F.team, { approved: true, ifRev: 2, proposal: right })).status).toBe(200)
  })
  it('a new fact takes the plain decision only; a word it does not know is invalid', async () => {
    expect(await decide(person(ADMIN, 'admin'), F.waitOld, { approved: true, ifRev: 1, proposal: 'change' })).toMatchObject({ status: 409, body: { error: { current: { key: F.waitOld, waiting: true } } } })
    expect((await decide(person(ADMIN, 'admin'), F.waitOld, { approved: true, ifRev: 1, proposal: 'new' })).status).toBe(400)
    expect(await row(F.waitOld)).toEqual({ status: 'waiting', rev: 1 })
  })
})

describe('route 78, PUT /api/memory/brand/:id/approved (failures 1, 3 and 4)', () => {
  it('an Admin approves: the line as it is now, active; gone from the waiting list, on the Memory page', async () => {
    const before = await lastLineId(db)
    const yes = await decide(person(ADMIN, 'admin'), F.waitOld, { approved: true, ifRev: 1 })
    expect(yes).toMatchObject({ status: 200, body: { key: F.waitOld, rev: 2, scope: 'brand', text: 'Kestrel wants PDFs' } })
    // An approved line says neither waiting nor forgotten: a client tells it from one that still waits.
    expect(yes.body.waiting).toBeUndefined()
    expect(yes.body.forgotten).toBeUndefined()
    expect(await row(F.waitOld)).toEqual({ status: 'active', rev: 2 })
    expect(keys(await waiting(person(ADMIN, 'admin')))).toEqual([F.waitNew])
    const page = await send(person(A, 'member'), 'GET', '/api/memory')
    expect(JSON.stringify(page.body)).toContain('Kestrel wants PDFs')
    expect((await linesSince(db, before)).map(l => [l.action, l.actor_id, l.target_id, JSON.parse(l.args_json)])).toEqual([['memory.approved', ADMIN, F.waitOld, { memoryId: F.waitOld, rev: 1 }]])
  })
  it('an Admin rejects: forgotten; route 45 can bring it back, waiting', async () => {
    const before = await lastLineId(db)
    expect(await decide(person(ADMIN, 'admin'), F.waitOld, { approved: false, ifRev: 1 })).toMatchObject({ status: 200, body: { key: F.waitOld, rev: 2, forgotten: true } })
    expect(await row(F.waitOld)).toEqual({ status: 'forgotten', rev: 2 })
    expect(await send(person(ADMIN, 'admin'), 'PUT', `/api/memory/brand/${F.waitOld}/forgotten`, { forgotten: false, ifRev: 2 })).toMatchObject({ status: 200, body: { rev: 3, waiting: true } })
    expect(await row(F.waitOld)).toEqual({ status: 'waiting', rev: 3 })
    expect((await linesSince(db, before)).map(l => [l.action, JSON.parse(l.args_json)])).toEqual([
      ['memory.rejected', { memoryId: F.waitOld, rev: 1 }],
      ['memory.restored', { memoryId: F.waitOld }],
    ])
  })
  it('a stale rev, an active or a forgotten fact: 409 with the fact as it is, nothing logged', async () => {
    expect((await decide(person(ADMIN, 'admin'), F.waitOld, { approved: true, ifRev: 1 })).status).toBe(200)
    const before = await lastLineId(db)
    expect(await decide(person(ADMIN, 'admin'), F.waitOld, { approved: true, ifRev: 1 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { key: F.waitOld, rev: 2 } } } })
    expect(await decide(person(ADMIN, 'admin'), F.team, { approved: false, ifRev: 1 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { key: F.team, rev: 1 } } } })
    expect(await decide(person(ADMIN, 'admin'), F.gone, { approved: true, ifRev: 1 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { key: F.gone, forgotten: true } } } })
    expect(await linesSince(db, before)).toEqual([])
    expect(await row(F.team)).toEqual({ status: 'active', rev: 1 })
  })
  it("a conflict's current says whether the fact still waits: a stale rev on a waiting fact carries waiting, an active one doesn't", async () => {
    await db.prepare('UPDATE memories SET rev = 2 WHERE id = ?').bind(F.waitNew).run()
    const stillWaiting = await decide(person(ADMIN, 'admin'), F.waitNew, { approved: true, ifRev: 1 })
    expect(stillWaiting).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { key: F.waitNew, rev: 2, waiting: true } } } })
    const active = await decide(person(ADMIN, 'admin'), F.team, { approved: true, ifRev: 1 })
    expect((active.body.error as { current: Record<string, unknown> }).current.waiting).toBeUndefined()
  })
  it('a Member is refused, and nothing changes', async () => {
    expect(await decide(person(A, 'member'), F.waitOld, { approved: true, ifRev: 1 })).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
    expect(await row(F.waitOld)).toEqual({ status: 'waiting', rev: 1 })
  })
  it('a bad id, an unknown id or a person fact is 404; nothing changes', async () => {
    for (const id of ['mem_short', 'nope', 'mem_apprRouteNoneaaaaaaaaa', F.own]) {
      expect(await decide(person(ADMIN, 'admin'), id, { approved: true, ifRev: 1 }), id).toEqual({ status: 404, body: { error: { code: 'not_found' } } })
    }
    expect(await row(F.own)).toEqual({ status: 'active', rev: 1 })
  })
  it('a strict body: an extra key, no ifRev, a wrong type or an ifRev out of bounds is 400', async () => {
    for (const body of [{ approved: true }, { ifRev: 1 }, { approved: 'yes', ifRev: 1 }, { approved: true, ifRev: 0 }, { approved: true, ifRev: 1_000_000_000 }, { approved: true, ifRev: 1, extra: 1 }, { forgotten: true, ifRev: 1 }]) {
      expect(await decide(person(ADMIN, 'admin'), F.waitOld, body), JSON.stringify(body)).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
    }
    expect(await row(F.waitOld)).toEqual({ status: 'waiting', rev: 1 })
  })
})

describe('route 188, GET /api/memory/brand/:id/proposals/:rev (failure 6)', () => {
  const ADA = person(A, 'member'), CY = person(ADMIN, 'admin')
  const store = memoryStore({ db })
  // Facts of each test's own: the audit log outlives a test, and an id is never used twice.
  let team = '', waits = ''
  beforeEach(async () => {
    team = newMemoryId()
    waits = newMemoryId()
    const add = (id: string, text: string, status: string) =>
      db.prepare("INSERT INTO memories (id, scope, text, status, created_by, created_at_ms, updated_at_ms) VALUES (?, 'brand', ?, ?, ?, 1, 1)").bind(id, text, status, A)
    await db.batch([add(team, 'We close on Fridays', 'active'), add(waits, 'Gifts go in the blue box', 'waiting')])
  })
  const by = (memberId: string) => ({ memberId, nowMs: NOW, requestId: `req-${Math.random()}` })
  const standing = async (p: Principal, id: string, rev: number | string) => {
    const r = await send(p, 'GET', `/api/memory/brand/${id}/proposals/${rev}`)
    return r.status === 200 ? r.body : r.status
  }
  /** New words for the approved fact, which then wait at rev 2. */
  const change = (text = 'We close on Mondays') => store.update({ ...by(A), id: team, text })

  it('while it waits, an Admin gets what a decision would land on; a Member gets the state alone', async () => {
    await change()
    expect(await standing(CY, team, 2)).toMatchObject({ state: 'waiting', now: { key: team, rev: 2, text: 'We close on Fridays', proposed: 'We close on Mondays', waiting: true } })
    expect(await standing(ADA, team, 2)).toEqual({ state: 'waiting' })
    expect(await standing(ADA, waits, 1)).toEqual({ state: 'waiting' })
  })
  it('a decision stays what it was, whatever happens to the rule after', async () => {
    await change()
    await decide(CY, team, { approved: true, ifRev: 2, proposal: 'change' })
    await change('We close on Tuesdays')
    await decide(CY, team, { approved: false, ifRev: 4, proposal: 'change' })
    await store.forget({ ...by(A), id: team })
    await decide(CY, team, { approved: true, ifRev: 6, proposal: 'retire' })
    for (const p of [ADA, CY]) expect(await Promise.all([2, 4, 6].map(rev => standing(p, team, rev)))).toEqual([{ state: 'approved' }, { state: 'rejected' }, { state: 'approved' }])
    await decide(CY, waits, { approved: false, ifRev: 1 })
    expect(await standing(ADA, waits, 1)).toEqual({ state: 'rejected' })
  })
  it('replaced by newer words, only an Admin is given those, and it stays replaced once they are decided', async () => {
    await change()
    await change('We close on Tuesdays')
    expect(await standing(ADA, team, 2)).toEqual({ state: 'replaced' })
    expect(await standing(CY, team, 2)).toMatchObject({ state: 'replaced', now: { rev: 3, proposed: 'We close on Tuesdays' } })
    await decide(CY, team, { approved: true, ifRev: 3, proposal: 'change' })
    expect(await standing(CY, team, 2)).toEqual({ state: 'replaced' })
    // A new rule reworded by whoever proposed it writes no line of its own.
    await store.update({ ...by(A), id: waits, text: 'Kestrel wants CSVs' })
    expect(await standing(ADA, waits, 1)).toEqual({ state: 'replaced' })
  })
  it('taken back by who proposed it, or gone with the rule an Admin forgot', async () => {
    await store.forget({ ...by(A), id: waits })
    expect(await standing(CY, waits, 1)).toEqual({ state: 'withdrawn' })
    await change()
    await change('We close on Fridays')
    expect(await standing(CY, team, 2)).toEqual({ state: 'withdrawn' })
    await change()
    await send(CY, 'PUT', `/api/memory/brand/${team}/forgotten`, { forgotten: true, ifRev: 4 })
    expect(await standing(ADA, team, 4)).toEqual({ state: 'removed' })
  })
  it('taken back stays taken back once another change waits, is decided, or the rule goes', async () => {
    await change()
    await change('We close on Fridays')
    await change('We close on Tuesdays')
    const both = async () => [await standing(ADA, team, 2), await standing(CY, team, 2)]
    const withdrawn = [{ state: 'withdrawn' }, { state: 'withdrawn' }]
    expect(await both()).toEqual(withdrawn)
    await decide(CY, team, { approved: true, ifRev: 4, proposal: 'change' })
    expect(await both()).toEqual(withdrawn)
    await send(CY, 'PUT', `/api/memory/brand/${team}/forgotten`, { forgotten: true, ifRev: 5 })
    expect(await both()).toEqual(withdrawn)
  })
  it('replaced stays replaced when what replaced it was reworded, taken back or gone with the rule', async () => {
    await store.update({ ...by(A), id: waits, text: 'Gifts go in the red box' })
    await store.update({ ...by(A), id: waits, text: 'Gifts go in the green box' })
    expect(await standing(ADA, waits, 1)).toEqual({ state: 'replaced' })
    await store.forget({ ...by(A), id: waits })
    expect(await Promise.all([1, 2, 3].map(rev => standing(ADA, waits, rev)))).toEqual([{ state: 'replaced' }, { state: 'replaced' }, { state: 'withdrawn' }])
    await change()
    await change('We close on Tuesdays')
    await send(CY, 'PUT', `/api/memory/brand/${team}/forgotten`, { forgotten: true, ifRev: 3 })
    expect(await Promise.all([2, 3].map(rev => standing(ADA, team, rev)))).toEqual([{ state: 'replaced' }, { state: 'removed' }])
  })
  it('a person fact, an unknown id, or a revision nothing waited at is 404', async () => {
    for (const [id, rev] of [[F.own, 1], [F.ownWaiting, 1], ['mem_apprRouteNoneaaaaaaaaa', 1], ['nope', 1], [team, 1], [waits, 2], [waits, 0], [waits, '1.0']] as const) {
      expect(await standing(CY, id, rev), `${id} ${rev}`).toBe(404)
    }
  })
})
