// Routes 52 to 56 and route 33's routine-trace rule through the real
// request path (api.ts, the real routes, matrix rows, stores and migrations; sign-in and the BrandAgent stood in for).
// Ways it can fail, written down first:
//  1. a person switches, deletes or restores a routine that isn't theirs (not an Admin); an Admin can't;
//  2. a stale ifRev writes, or answers anything but conflict with the routine as it is now;
//  3. Run now isn't idempotent by clientKey, opens a second run for one routine, runs a deleted routine, a team routine
//     with a legacy Watch setting, or refuses a disabled one; a clientKey with a "." gets in;
//  4. restore backfills the slots missed while deleted; a write's audit or Activity line is missing, doubled or names
//     a routine's text;
//  5. canManage says yes where the write would refuse (or no where it would pass); the list leaks a deleted routine
//     into `routines`;
//  6. route 33: a routine's creator can't read its run's trace, or anyone else can (an Admin included); an Admin can't
//     read a system routine's run trace, or a Member can; a person reads another person's chat trace (an Admin a
//     Member's or another Admin's), or a chat owned by the routine principal with no slot row is readable; route 24:
//     anyone reads a routine run's chat, or an Admin gets a different answer from a Member on it;
//  7. route 86: a routine's runs leak another routine's, come back oldest first or past the cap, show a run id other than
//     as the steps link, a failure code or a timing; the steps link shows to a viewer route 33 would refuse, or not to
//     one it would show; a routine with no runs isn't an empty list; an unknown (another brand's), deleted or malformed
//     id answers anything but 404;
//  8. route 175: a team member can't read a routine run's chat, or anyone reads through it a chat that isn't a started
//     run of that routine (a person's chat named by a slot, a chat with no slot, another routine's run, a run that
//     never started); a deleted routine's run is lost, or opens for someone who couldn't read it before; reading it opens a door to sending in it (route 29 stays 404);
//  9. a team routine's run summary shows on route 52 or 86 to a viewer who may not read that run's chat (its creator
//     holds a personal connection); route 175 lists a card the reader may not see on Approvals, or none of the run's;
//     an approval card names its run's chat to a viewer who may not read it.
import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { routes } from '../routes.ts'
import { instantOf } from '../activity/render.ts'
import { firstChars } from './routines.ts'
import { SYSTEM_ROUTINE_DESCRIPTIONS } from '../routines/prompts.ts'
import { teamRoutineTurn } from '../prompt/routines/common.ts'
import { MIN, addPerson, fresh, insertRoutine, insertSlot, routine, setStage, setZone, slotsOf } from '../routines/test-kit.ts'

const db = env.DB
const NOW = Date.parse('2026-06-01T12:00:00Z')
const ALEX = 'm_rt_alex'
const SAM = 'm_rt_sam'
const ADMIN = 'm_rt_admin'
const ADMIN2 = 'm_rt_admin2'

const person = (memberId: string, role: 'member' | 'admin' = 'member'): Principal => ({ kind: 'person', memberId, role, subject: `s-${memberId}`, requestId: `req-${Math.random()}`, expMs: NOW + 600_000 })

/** The BrandAgent stand-in: counts pokes, and answers traces by scope (a routine turn for `m_system`, Alex's own for Alex). */
let pokes = 0
const TRACES: Record<string, string> = {
  r_RoutineRunAAAAAAAAAAAA: 'm_system', t_PersonSlotAAAAAAAAAAAA: ALEX, t_RoutineTurnAAAAAAAAAAA: 'm_system', t_AlexTurnAAAAAAAAAAAAAA: ALEX,
  t_OrphanTurnAAAAAAAAAAAA: 'm_system', t_Admin2TurnAAAAAAAAAAAA: ADMIN2, t_SystemTurnAAAAAAAAAAAA: 'm_system', t_Admin2RtTurnAAAAAAAAAA: 'm_system',
}
const agent = {
  poke: async (p: { kind: string; id: string }) => {
    if (p.kind !== 'routine-tick' || p.id !== 'routine-poke') throw new Error('an unexpected poke')
    pokes++
  },
  getTrace: async (id: string, scope: { owner: string }) =>
    // The title as the run's object builds it: the turn's text, which for a routine run is its prompt.
    (Object.hasOwn(TRACES, id) && TRACES[id] === scope.owner ? { id, title: teamRoutineTurn('Check the stock levels.').slice(0, 120), steps: [] } : null),
  /** A chat read asks for its runs and steps first; the chat of a routine run is another person's, so it is answered 404 and these are thrown away. */
  chatOpen: async () => ({ runs: [], steps: {} }),
}
const testEnv = { ...env, BRAND_AGENT: { getByName: () => agent } } as unknown as Env

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
async function send(principal: Principal, method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown) {
  const parts: ApiParts = { authenticate: async () => ({ principal }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }
  const req = new Request(`http://brand.localhost:8787${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'http://brand.localhost:8787' },
  })
  const res = await api(parts, req, testEnv, ctx, `req-${Math.random()}`)
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}
const list = async (p: Principal) => (await send(p, 'GET', '/api/routines')).body as { routines: Record<string, any>[]; deleted: Record<string, any>[] }
const row = (id: string) => db.prepare('SELECT rev, enabled, deleted_at_ms, checked_until_ms FROM routines WHERE id = ?').bind(id).first()
/** A connected tool of `owner`'s. `known`: 0 while the copy isn't told whose it is. */
const connect = (slug: string, owner: string | null, { name = 'Invented desk', known = 1 }: { name?: string; known?: 0 | 1 } = {}) => db.prepare(
  `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
   VALUES (?, ?, ?, '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_rt', ?, ?)`,
).bind(`mcp:${slug}`, slug, name, owner, known)
/** An approval card Alex's routine run (or chat) asked for. */
const card = (id: string, o: { chatId: string; origin?: 'routine' | 'chat'; state?: string; verdict?: string; accountId?: string; operation?: string; scopeKey?: string; title?: string }) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
     policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES (?, 1, ?, ?, ?, 'tool', ?, ?, ?, ?, 1, ?, 1, '{}', ?, '{}', ?, 1, 1, ?, ?, ?, ?)`,
).bind(
  id, o.state ?? 'waiting', o.verdict ?? 'exact', o.origin ?? 'routine', ALEX, ALEX, o.chatId, o.accountId ?? 'shopify:store', o.operation ?? 'shopify.order.tag_add', o.scopeKey ?? 'k',
  `h_${id}`, JSON.stringify({ title: o.title ?? 'Tag 1 order', lines: [], label: 'Shopify', nudge: false }), NOW + 600 * MIN, NOW, NOW,
)
const actions = async (since: number) => (await linesSince(db, since)).map(l => [l.action, l.actor_id])

beforeAll(async () => {
  // api.ts reads the clock itself (Date.now): fixed here so `next` and the stamps are literal.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  await addPerson(ALEX)
  await addPerson(SAM)
  await addPerson(ADMIN, 'admin')
  await addPerson(ADMIN2, 'admin')
})
afterAll(() => {
  vi.useRealTimers()
})
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
  pokes = 0
})

describe('route 52: the list', () => {
  it('lists live routines (newest first) and deleted ones apart, with words, next, need, canManage and rev', async () => {
    const a = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, days_mask: 31, hour: 6, minute: 30, created_at_ms: NOW - 2 }))
    const b = await insertRoutine(routine({ creator_id: SAM, checked_until_ms: NOW, days_mask: 1 | 8, created_at_ms: NOW - 1, instruction: 'Use orders_search with processedFrom.', description: 'Counts the socks.' }))
    const gone = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, deleted_at_ms: NOW - 5 }))
    const seen = await list(person(ALEX))
    expect(seen.routines.map(r => r.id)).toEqual([b.id, a.id])
    expect(seen.deleted.map(r => r.id)).toEqual([gone.id])
    expect((seen as unknown as { enabled: Record<string, boolean> }).enabled).toEqual({ [a.id]: true, [b.id]: true, [gone.id]: true })
    // 2026-06-01 is a Monday; 12:00Z is 08:00 EDT, so the next weekday 06:30 is Tuesday's (10:30Z).
    expect(seen.routines[1]).toEqual({
      id: a.id, name: 'Check stock', what: '', freq: 'Weekdays', day: '', time: { hour: 6, minute: 30 },
      next: { iso: '2026-06-02T10:30:00.000Z', ms: Date.parse('2026-06-02T10:30:00Z') }, need: 1, by: 'Test person', drafts: false, canManage: true, instruction: 'Check the stock levels.', rev: 1,
    })
    expect(seen.routines[0]).toMatchObject({ freq: 'Weekly', day: 'Monday, Thursday', canManage: false })
    // The description when it has one, else nothing (above): never the instruction, which stands apart for whoever may manage it.
    expect(seen.routines[0].what).toBe('Counts the socks.')
    expect(JSON.stringify(seen.routines[0])).not.toContain('orders_search')
    expect((await list(person(ADMIN, 'admin'))).routines.every(r => r.canManage)).toBe(true)
  })

  it('sends a team routine\'s whole instruction to its maker and an Admin, in the list and a write\'s answer, and never to another Member', async () => {
    const instruction = `Use orders_search with processedFrom.\n\n${'Then look again. '.repeat(200)}`.trim()
    const r = await insertRoutine(routine({ creator_id: SAM, checked_until_ms: NOW, instruction, description: 'Counts the socks.' }))
    const gone = await insertRoutine(routine({ creator_id: SAM, checked_until_ms: NOW, instruction: 'A deleted one.', deleted_at_ms: NOW - 5 }))
    const builtIn = await insertRoutine(routine({ creator_id: 'm_system', checked_until_ms: NOW, origin: 'system', prompt_ref: Object.keys(SYSTEM_ROUTINE_DESCRIPTIONS)[0], instruction: 'A built-in one.' }))
    // Neither the deleted one's nor the built-in one's is sent to anyone: neither runs it.
    for (const [who, sent] of [[person(SAM), { [r.id]: instruction }], [person(ADMIN, 'admin'), { [r.id]: instruction }], [person(ALEX), {}]] as const) {
      const all = Object.values(await list(who)).flat().filter(x => typeof x === 'object')
      expect(all.map(x => x.id)).toEqual(expect.arrayContaining([r.id, gone.id, builtIn.id]))
      expect(Object.fromEntries(all.filter(x => 'instruction' in x).map(x => [x.id, x.instruction]))).toEqual(sent)
    }
    // A stale write answers the routine as it is now, to a Member who may not manage it too: without the instruction.
    const stale = await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 9 })
    expect(stale).toMatchObject({ status: 409, body: { error: { current: { routine: { id: r.id, canManage: false } } } } })
    expect(JSON.stringify(stale)).not.toContain('orders_search')
    expect((await send(person(SAM), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 1 })).body).toMatchObject({ routine: { instruction }, enabled: false })
  })

  it('words a routine with several times and a monthly one: times only when there is more than one, next within a month', async () => {
    const twice = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, hour: 8, minute: 0, more_times: '12:30,20:00', created_at_ms: NOW - 2 }))
    const monthly = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, days_mask: 1, hour: 9, minute: 0, month_day: 28, created_at_ms: NOW - 1 }))
    const last = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, days_mask: 1, hour: 9, minute: 15, more_times: '17:00', month_day: -1, created_at_ms: NOW }))
    const seen = (await list(person(ALEX))).routines
    const by = (id: string) => seen.find(r => r.id === id)
    // 2026-06-01 12:00Z is 08:00 EDT: 08:00 is due this minute (not after it), so the next is 12:30 EDT.
    expect(by(twice.id)).toMatchObject({ freq: 'Daily', day: '', time: { hour: 8, minute: 0 }, times: [{ hour: 8, minute: 0 }, { hour: 12, minute: 30 }, { hour: 20, minute: 0 }], next: { iso: '2026-06-01T16:30:00.000Z' } })
    expect(by(monthly.id)).toMatchObject({ freq: 'Monthly', day: '28th', time: { hour: 9, minute: 0 }, next: { iso: '2026-06-28T13:00:00.000Z' } })
    expect(by(monthly.id)).not.toHaveProperty('times')
    expect(by(last.id)).toMatchObject({ freq: 'Monthly', day: 'last day', times: [{ hour: 9, minute: 15 }, { hour: 17, minute: 0 }], next: { iso: '2026-06-30T13:15:00.000Z' } })
  })

  it('lists at most the 50 most recently deleted (L5)', async () => {
    const ids: string[] = []
    for (let i = 0; i < 51; i++) ids.push((await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, deleted_at_ms: NOW - 100 + i }))).id)
    const seen = await list(person(ALEX))
    expect(seen.deleted.map(r => r.id)).toEqual(ids.slice(1).reverse())
  })

})

describe('routes 53, 55 and 56: switch, delete and restore', () => {
  /** Activity lines of one routine's writes. */
  const routineLines = async (id: string) =>
    (await db.prepare("SELECT template, actor_id, fields_json FROM activity_lines WHERE source = 'routine' AND source_key LIKE ? ORDER BY source_key").bind(`${id}|%`).all()).results

  it('the creator and an Admin may; another member may not, and a refusal writes nothing', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW - 3 * 86_400_000 }))
    // The marker before the refused attempts: they must leave no audit or Activity line.
    const before = await lastLineId(db)
    const no = await send(person(SAM), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 1 })
    expect(no).toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'not_owner' } } })
    expect((await send(person(SAM), 'POST', `/api/routines/${r.id}/delete`, { ifRev: 1 })).status).toBe(403)
    expect(await row(r.id)).toMatchObject({ rev: 1, enabled: 1, deleted_at_ms: null })
    expect(await actions(before)).toEqual([])
    expect(await routineLines(r.id)).toEqual([])
    expect(pokes).toBe(0)

    const off = await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 1 })
    expect(off.status).toBe(200)
    expect(off.body).toMatchObject({ routine: { id: r.id, rev: 2, canManage: true }, enabled: false })
    const del = await send(person(ADMIN, 'admin'), 'POST', `/api/routines/${r.id}/delete`, { ifRev: 2 })
    expect(del.body).toMatchObject({ routine: { rev: 3 }, enabled: false })
    const back = await send(person(ALEX), 'POST', `/api/routines/${r.id}/restore`, { ifRev: 3 })
    expect(back.body).toMatchObject({ routine: { rev: 4 } })
    expect(await row(r.id)).toMatchObject({ rev: 4, enabled: 0, deleted_at_ms: null, checked_until_ms: NOW })
    expect(await actions(before)).toEqual([
      ['routine.enabled', ALEX], ['routine.deleted', ADMIN], ['routine.restored', ALEX],
    ])
    expect(await routineLines(r.id)).toEqual([
      { template: 'routine_changed', actor_id: ALEX, fields_json: '{}' },
      { template: 'routine_deleted', actor_id: ADMIN, fields_json: '{}' },
      { template: 'routine_restored', actor_id: ALEX, fields_json: '{}' },
    ])
    // A switch and a restore poke the tick; a delete has nothing for it to do.
    expect(pokes).toBe(2)
  })

  it('a non-manager can\'t restore a deleted routine: 403, the row unchanged, no audit or Activity line (H3)', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW - 86_400_000, deleted_at_ms: NOW - 1000 }))
    const before = await lastLineId(db)
    expect(await send(person(SAM), 'POST', `/api/routines/${r.id}/restore`, { ifRev: 1 })).toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'not_owner' } } })
    expect(await row(r.id)).toEqual({ rev: 1, enabled: 1, deleted_at_ms: NOW - 1000, checked_until_ms: NOW - 86_400_000 })
    expect(await actions(before)).toEqual([])
    expect(await routineLines(r.id)).toEqual([])
    expect(pokes).toBe(0)
  })

  it('Remove now: another member gets 403; the creator\'s takes it off the list for good, and a restore is then 404', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, deleted_at_ms: NOW - 1000 }))
    const before = await lastLineId(db)
    expect(await send(person(SAM), 'POST', `/api/routines/${r.id}/purge`, { ifRev: 1 })).toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'not_owner' } } })
    expect(await actions(before)).toEqual([])
    expect(await send(person(ALEX), 'POST', `/api/routines/${r.id}/purge`, { ifRev: 1 })).toMatchObject({ status: 200, body: { routine: { id: r.id, rev: 2 } } })
    expect((await send(person(ALEX), 'GET', '/api/routines')).body).toMatchObject({ deleted: [], purged: [r.id] })
    expect((await send(person(ADMIN, 'admin'), 'POST', `/api/routines/${r.id}/restore`, { ifRev: 2 })).status).toBe(404)
    expect(await actions(before)).toEqual([['routine.purged', ALEX]])
    expect(await routineLines(r.id)).toEqual([{ template: 'routine_purged', actor_id: ALEX, fields_json: '{}' }])
  })

  it('a restore at the cap of 50 live team routines is 403 routine_limit, the row unchanged (#312 review)', async () => {
    for (let i = 0; i < 50; i++) await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, deleted_at_ms: NOW - 1000 }))
    expect(await send(person(ALEX), 'POST', `/api/routines/${r.id}/restore`, { ifRev: 1 })).toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'routine_limit' } } })
    expect(await row(r.id)).toMatchObject({ rev: 1, deleted_at_ms: NOW - 1000 })
    expect(pokes).toBe(0)
  })

  it('a restore whose cursor was old when it was deleted starts at now: no backfill (L3)', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW - 5 * 86_400_000, deleted_at_ms: NOW - 4 * 86_400_000 }))
    expect((await send(person(ALEX), 'POST', `/api/routines/${r.id}/restore`, { ifRev: 1 })).status).toBe(200)
    expect(await row(r.id)).toMatchObject({ deleted_at_ms: null, checked_until_ms: NOW })
  })

  it('a write\'s answer keeps the routine\'s last run (H1)', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const slot = await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: 0, creator_id: ALEX, ended_at_ms: NOW - 60_000, result_text: 'Found 3 things' })
    await db.prepare('UPDATE routines SET last_slot_key = ? WHERE id = ?').bind(slot.slot_key, r.id).run()
    const last = { at: { iso: new Date(NOW - 60_000).toISOString(), ms: NOW - 60_000 }, result: 'Found 3 things' }
    expect((await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 1 })).body.routine.last).toEqual(last)
    expect((await send(person(ALEX), 'POST', `/api/routines/${r.id}/delete`, { ifRev: 2 })).body.routine.last).toEqual(last)
    expect((await send(person(ALEX), 'POST', `/api/routines/${r.id}/restore`, { ifRev: 3 })).body.routine.last).toEqual(last)
    expect((await send(person(ALEX), 'POST', `/api/routines/${r.id}/delete`, { ifRev: 1 })).body.error.current.routine.last).toEqual(last)
  })

  it('a stale ifRev is conflict with the routine and its switch as they are now', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 1 })
    const stale = await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: true, ifRev: 1 })
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'conflict', current: { routine: { id: r.id, rev: 2 }, enabled: false } })
    expect(await row(r.id)).toMatchObject({ rev: 2, enabled: 0, deleted_at_ms: null })
  })

  it('an unknown routine, a bad id or a bad body is refused and writes nothing', async () => {
    const before = await lastLineId(db)
    expect((await send(person(ALEX), 'PUT', '/api/routines/rt_NobodyAAAAAAAAAAAAAAAA/enabled', { on: true, ifRev: 1 })).status).toBe(404)
    expect((await send(person(ALEX), 'POST', '/api/routines/not-an-id!/delete', { ifRev: 1 })).status).toBe(404)
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    expect((await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: 'yes', ifRev: 1 })).status).toBe(400)
    expect((await send(person(ALEX), 'POST', `/api/routines/${r.id}/delete`, { ifRev: 1, extra: 1 })).status).toBe(400)
    expect(await actions(before)).toEqual([])
  })
})

describe('route 54: Run now', () => {
  it('is idempotent by clientKey, one open run per routine (run_open with that run), allowed on a disabled routine', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, enabled: 0 }))
    const first = await send(person(SAM), 'POST', `/api/routines/${r.id}/run`, { clientKey: 'run-key-0001' })
    expect(first).toEqual({ status: 200, body: { routine: r.id, at: { iso: new Date(NOW).toISOString(), ms: NOW } } })
    expect(await send(person(SAM), 'POST', `/api/routines/${r.id}/run`, { clientKey: 'run-key-0001' })).toEqual(first)
    const second = await send(person(ALEX), 'POST', `/api/routines/${r.id}/run`, { clientKey: 'run-key-0002' })
    expect(second).toEqual({ status: 409, body: { error: { code: 'conflict', reason: 'run_open', current: first.body } } })
    expect((await slotsOf(r.id)).map(s => [s.kind, s.state, s.requested_by])).toEqual([['manual', 'claimed', SAM]])
    expect(pokes).toBe(2)
    const lines = await db.prepare("SELECT actor_id FROM audit_log WHERE action = 'routine.run_now' AND target_id = ?").bind(r.id).all()
    expect(lines.results).toEqual([{ actor_id: SAM }])
  })

  it('a deleted routine is 404; a team routine runs with Watch stored; a key with a "." is invalid', async () => {
    const gone = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, deleted_at_ms: NOW - 1 }))
    expect((await send(person(ALEX), 'POST', `/api/routines/${gone.id}/run`, { clientKey: 'run-key-0003' })).status).toBe(404)
    const team = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    expect((await send(person(ALEX), 'POST', `/api/routines/${team.id}/run`, { clientKey: 'run.key.0004' })).status).toBe(400)
    await setStage('Watch')
    expect((await send(person(ALEX), 'POST', `/api/routines/${team.id}/run`, { clientKey: 'run-key-0005' })).status).toBe(200)
    expect((await slotsOf(team.id)).map(s => [s.kind, s.state])).toEqual([['manual', 'claimed']])
  })
})

describe('route 33: a routine run\'s trace (OC 6)', () => {
  beforeEach(async () => {
    await db.prepare("DELETE FROM chats WHERE id IN ('rc_trace_routine', 'rc_trace_orphan', 'c_trace_person', 'rc_trace_system', 'rc_trace_admin2')").run()
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const sys = await insertRoutine(routine({ creator_id: 'm_system', checked_until_ms: NOW }))
    const a2 = await insertRoutine(routine({ creator_id: ADMIN2, checked_until_ms: NOW }))
    await insertSlot({ routine_id: sys.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, chat_id: 'rc_trace_system', creator_id: 'm_system', turn_id: 't_SystemTurnAAAAAAAAAAAA' })
    await insertSlot({ routine_id: a2.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, chat_id: 'rc_trace_admin2', creator_id: ADMIN2, turn_id: 't_Admin2RtTurnAAAAAAAAAA' })
    await db.batch([
      db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('rc_trace_routine', 'm_system', 'Check stock, 2026-06-01', 0, 0)"),
      db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('rc_trace_system', 'm_system', 'Morning check, 2026-06-01', 0, 0)"),
      db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('rc_trace_admin2', 'm_system', 'Weekly sales, 2026-06-01', 0, 0)"),
      db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('rc_trace_orphan', 'm_system', 'Orphan', 0, 0)"),
      db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_trace_person', ?, 'Alex chat', 0, 0)").bind(ALEX),
    ])
    // A slot row whose chat is a person's (not the routine principal's): the rule must not admit it.
    await insertSlot({ routine_id: r.id, local_date: '2026-06-02', claimed_at_ms: 0, chat_id: 'c_trace_person', creator_id: ALEX, turn_id: 't_PersonSlotAAAAAAAAAAAA' })
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: 0, chat_id: 'rc_trace_routine', creator_id: ALEX, run_id: 'r_RoutineRunAAAAAAAAAAAA', turn_id: 't_RoutineTurnAAAAAAAAAAA' })
  })

  // One door: a person's routine run trace is its creator's only; a system routine's is an Admin's.
  it('a routine\'s creator reads its run\'s trace and nobody else does; still not another person\'s chat; a routine-principal chat with no slot stays 404', async () => {
    const NOT_FOUND = { status: 404, body: { error: { code: 'not_found' } } }
    for (const id of ['t_RoutineTurnAAAAAAAAAAA', 'r_RoutineRunAAAAAAAAAAAA']) {
      expect((await send(person(ALEX), 'GET', `/api/traces/${id}`)).status, id).toBe(200)
      const asMember = await send(person(SAM), 'GET', `/api/traces/${id}`)
      expect(asMember, id).toEqual(NOT_FOUND)
      expect(await send(person(ADMIN, 'admin'), 'GET', `/api/traces/${id}`), id).toEqual(asMember)
    }
    // Another Admin's routine: its creator reads it; an Admin gets the same 404 as a Member.
    expect((await send(person(ADMIN2, 'admin'), 'GET', '/api/traces/t_Admin2RtTurnAAAAAAAAAA')).status).toBe(200)
    expect(await send(person(ADMIN, 'admin'), 'GET', '/api/traces/t_Admin2RtTurnAAAAAAAAAA')).toEqual(NOT_FOUND)
    expect(await send(person(SAM), 'GET', '/api/traces/t_Admin2RtTurnAAAAAAAAAA')).toEqual(NOT_FOUND)
    // A system routine (the morning check's kind): an Admin reads it, a Member gets 404.
    expect((await send(person(ADMIN, 'admin'), 'GET', '/api/traces/t_SystemTurnAAAAAAAAAAAA')).status).toBe(200)
    expect(await send(person(SAM), 'GET', '/api/traces/t_SystemTurnAAAAAAAAAAAA')).toEqual(NOT_FOUND)
    expect(await send(person(ALEX), 'GET', '/api/traces/t_SystemTurnAAAAAAAAAAAA')).toEqual(NOT_FOUND)
    expect((await send(person(ALEX), 'GET', '/api/traces/t_AlexTurnAAAAAAAAAAAAAA')).status).toBe(200)
    expect((await send(person(ADMIN, 'admin'), 'GET', '/api/traces/t_OrphanTurnAAAAAAAAAAAA')).status).toBe(404)
    // A slot row naming a person's chat is never admitted for another person.
    expect((await send(person(SAM), 'GET', '/api/traces/t_PersonSlotAAAAAAAAAAAA')).status).toBe(404)
  })

  it('a routine run\'s line is the routine\'s name and when it ran, never the turn\'s prompt text', async () => {
    for (const id of ['t_RoutineTurnAAAAAAAAAAA', 'r_RoutineRunAAAAAAAAAAAA']) {
      const res = await send(person(ALEX), 'GET', `/api/traces/${id}`)
      expect(res.body, id).toMatchObject({ title: 'Check stock', ranAtMs: 0 })
      expect(JSON.stringify(res.body), id).not.toContain("You're running a routine")
      expect(JSON.stringify(res.body), id).not.toContain('Check the stock levels.')
    }
    // A person's own task keeps what they asked.
    expect((await send(person(ALEX), 'GET', '/api/traces/t_AlexTurnAAAAAAAAAAAAAA')).body).not.toHaveProperty('ranAtMs')
  })

  // One door (plan 2.5): the routine run's chat itself stays closed to every person, an Admin included; and an Admin
  // reads neither a Member's chat trace nor another Admin's.
  it("an Admin gets the same 404 as a Member on a routine run's chat, a Member's chat trace and another Admin's", async () => {
    for (const path of ['/api/chats/rc_trace_routine', '/api/traces/t_AlexTurnAAAAAAAAAAAAAA', '/api/traces/t_Admin2TurnAAAAAAAAAAAA']) {
      const asMember = await send(person(SAM), 'GET', path)
      expect(asMember, path).toEqual({ status: 404, body: { error: { code: 'not_found' } } })
      expect(await send(person(ADMIN, 'admin'), 'GET', path), path).toEqual(asMember)
    }
    expect((await send(person(ADMIN2, 'admin'), 'GET', '/api/traces/t_Admin2TurnAAAAAAAAAAAA')).status).toBe(200)
  })
})

describe('route 86: a routine\'s runs', () => {
  const runs = async (p: Principal, id: string, query = '') => send(p, 'GET', `/api/routines/${id}/runs${query}`)

  it('answers its own runs newest first: when, outcome, one plain line, a Run now marked, the steps link only for its creator', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const other = await insertRoutine(routine({ creator_id: SAM, checked_until_ms: NOW }))
    const mine = { creator_id: ALEX }
    await insertSlot({ routine_id: other.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: SAM })
    await insertSlot({ ...mine, routine_id: r.id, local_date: '2026-05-30', claimed_at_ms: NOW - 3000 * MIN, state: 'missed', reason: 'late', started_at_ms: null, ended_at_ms: null, outcome: null })
    await insertSlot({ ...mine, routine_id: r.id, local_date: '2026-05-31', claimed_at_ms: NOW - 1500 * MIN, outcome: 'failed', failure: 'run_failed', run_id: 'r_FailedRunAAAAAAAAAAAAAA', turn_id: 't_FailedTurnAAAAAAAAAAAAA', chat_id: 'rc_FailedChatAAAAAAAAAAAA' })
    await insertSlot({ ...mine, routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - 120 * MIN, started_at_ms: NOW - 119 * MIN, result_text: 'Found 2 low-stock items (fixed: 1 cut)', run_id: 'r_DoneRunAAAAAAAAAAAAAAAA' })
    await insertSlot({ ...mine, routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, kind: 'manual', slot_key: `now|${r.id}|key-12345678`, state: 'claimed', started_at_ms: null, ended_at_ms: null, outcome: null })
    const lines = [
      { at: instantOf(NOW - MIN), outcome: 'running', result: "It's running", manual: true },
      { at: instantOf(NOW - 119 * MIN), outcome: 'done', result: 'Found 2 low-stock items', manual: false, trace: 'r_DoneRunAAAAAAAAAAAAAAAA' },
      { at: instantOf(NOW - 1500 * MIN), outcome: 'failed', result: 'It stopped before it finished', manual: false, trace: 'r_FailedRunAAAAAAAAAAAAAA', chatId: 'rc_FailedChatAAAAAAAAAAAA' },
      { at: instantOf(NOW - 3000 * MIN), outcome: 'skipped', result: 'It missed its time', manual: false },
    ]
    expect(await runs(person(ALEX), r.id)).toEqual({ status: 200, body: { runs: lines } })
    // Route 33 refuses anyone else this routine's steps (an Admin included), so nobody else is offered the link.
    const noSteps = lines.map(({ trace: _t, ...line }) => line)
    for (const who of [person(SAM), person(ADMIN, 'admin')]) expect(await runs(who, r.id)).toEqual({ status: 200, body: { runs: noSteps } })
  })

  it('a system routine\'s runs offer the steps link to an Admin, not to a Member', async () => {
    const r = await insertRoutine(routine({ creator_id: 'm_system', checked_until_ms: NOW }))
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: 'm_system', run_id: 'r_SystemRunAAAAAAAAAAAAAA' })
    expect(((await runs(person(ADMIN, 'admin'), r.id)).body.runs as { trace?: string }[])[0].trace).toBe('r_SystemRunAAAAAAAAAAAAAA')
    expect(((await runs(person(SAM), r.id)).body.runs as { trace?: string }[])[0]).not.toHaveProperty('trace')
  })

  it('a routine with no runs answers an empty list; at most 20 runs come back', async () => {
    const quiet = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    expect(await runs(person(ALEX), quiet.id)).toEqual({ status: 200, body: { runs: [] } })
    const busy = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    for (let i = 1; i <= 21; i++) await insertSlot({ routine_id: busy.id, local_date: `2026-05-${String(i).padStart(2, '0')}`, claimed_at_ms: NOW - (40 - i) * 1440 * MIN })
    const got = (await runs(person(ALEX), busy.id)).body.runs as { at: { ms: number } }[]
    expect(got).toHaveLength(20)
    expect(got[0].at.ms).toBe(NOW - 19 * 1440 * MIN)
    expect(got[19].at.ms).toBe(NOW - 38 * 1440 * MIN)
  })

  it('another brand\'s routine (an id this brand\'s D1 doesn\'t have), a deleted one or a bad id is 404; a query is invalid', async () => {
    expect(await runs(person(ALEX), 'rt_OtherBrandAAAAAAAAAAAA')).toEqual({ status: 404, body: { error: { code: 'not_found' } } })
    const gone = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW, deleted_at_ms: NOW - 5 }))
    await insertSlot({ routine_id: gone.id, local_date: '2026-05-31', claimed_at_ms: NOW - 1500 * MIN })
    expect((await runs(person(ALEX), gone.id)).status).toBe(404)
    expect((await runs(person(ALEX), 'not-a-routine')).status).toBe(404)
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    expect((await runs(person(ALEX), r.id, '?limit=50')).body).toEqual({ error: { code: 'invalid' } })
  })

})

describe('firstChars', () => {
  it('keeps text that fits, ends a longer one at a whole word with an ellipsis, and cuts a single long word', () => {
    expect(firstChars('Check stock.', 12)).toBe('Check stock.')
    expect(firstChars('Check the stock levels now', 16)).toBe('Check the stock…')
    expect(firstChars('x'.repeat(30), 10)).toBe(`${'x'.repeat(9)}…`)
  })

  it('never ends on half of an emoji, and gives text of only spaces back empty, not a bare ellipsis', () => {
    expect(firstChars('😀'.repeat(150), 200)).toBe(`${'😀'.repeat(99)}…`)
    expect(firstChars(`a${'😀'.repeat(150)}`, 200)).toBe(`a${'😀'.repeat(99)}…`)
    expect(firstChars(' '.repeat(250), 200)).toBe('')
    expect(firstChars(`\n\t${' '.repeat(250)}`, 200)).toBe('')
  })
})

describe("route 175: a routine run's chat, read-only for the team", () => {
  const NOT_FOUND = { status: 404, body: { error: { code: 'not_found' } } }
  const read = (p: Principal, id: string, chatId: string) => send(p, 'GET', `/api/routines/${id}/runs/${chatId}`)
  const chat = (id: string, owner: string) => db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 0, 0)').bind(id, owner, id)
  /** The run's prompt (said by the routine principal) and its report, as tick.ts and the turn store them. */
  const said = (chatId: string, pos: number, role: 'user' | 'agent', text: string) => {
    const turn = `t_${chatId.slice(3)}`, run = `r_${chatId.slice(3)}`
    return role === 'user'
      ? db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, ?, ?, ?, 'user', 'm_system', ?, ?)")
        .bind(`${turn}.u`, chatId, run, turn, pos, text, NOW + pos)
      : db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', ?, ?, '{}', 'sonnet', ?)")
        .bind(`${turn}.0`, chatId, run, turn, pos, text, JSON.stringify({ type: 'text', text }), NOW + pos)
  }

  it('any team member or Admin reads the run that started: its prompt and report, as route 24 pages a chat; the line names the chat', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const chatId = `rc_${r.id.slice(3)}`
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: chatId, turn_id: `t_${chatId.slice(3)}`, run_id: `r_${chatId.slice(3)}` })
    await db.batch([chat(chatId, 'm_system'), said(chatId, 0, 'user', 'Check stock'), said(chatId, 1, 'agent', 'Two items are low.')])
    for (const who of [person(ALEX), person(SAM), person(ADMIN, 'admin')]) {
      const got = await read(who, r.id, chatId)
      expect(got.status).toBe(200)
      // Newest first, as route 24 pages a chat.
      expect(got.body.messages).toMatchObject([{ role: 'agent', part: { type: 'text', text: 'Two items are low.' } }, { role: 'user', text: 'Check stock' }])
      expect(got.body.nextCursor).toBeNull()
      expect(((await send(who, 'GET', `/api/routines/${r.id}/runs`)).body.runs as { chatId?: string }[])[0].chatId).toBe(chatId)
    }
  })

  it('a stored part of a kind this build doesn\'t know still opens the run, as it is', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const chatId = `rc_${r.id.slice(3)}`
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: chatId, turn_id: `t_${chatId.slice(3)}`, run_id: `r_${chatId.slice(3)}` })
    await db.batch([chat(chatId, 'm_system'), said(chatId, 0, 'user', 'Check stock'), said(chatId, 1, 'agent', 'Two items are low.')])
    await db.prepare('UPDATE chat_messages SET part_json = ? WHERE chat_id = ? AND role = ?').bind(JSON.stringify({ type: 'from_a_newer_build', x: 1 }), chatId, 'agent').run()
    const got = await read(person(SAM), r.id, chatId)
    expect(got.status).toBe(200)
    expect(got.body.messages).toMatchObject([{ role: 'agent', part: { type: 'from_a_newer_build', x: 1 } }, { role: 'user', text: 'Check stock' }])
  })

  it("a run whose creator holds a personal connection is the creator's alone; its line opens nothing for anyone else", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const chatId = `rc_${r.id.slice(3)}`
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: chatId, turn_id: `t_${chatId.slice(3)}`, run_id: `r_${chatId.slice(3)}` })
    await db.batch([chat(chatId, 'm_system'), said(chatId, 0, 'user', 'Check stock'), said(chatId, 1, 'agent', 'Two items are low.')])
    // The run's summary rides with its chat: on its line (route 86) and as the routine's last run (route 52).
    await db.batch([
      db.prepare("UPDATE routine_slots SET summary_text = 'Sent 1 notice' WHERE chat_id = ?").bind(chatId),
      db.prepare('UPDATE routines SET last_slot_key = (SELECT slot_key FROM routine_slots WHERE chat_id = ?) WHERE id = ?').bind(chatId, r.id),
    ])
    const lineChat = async (who: Principal) => {
      const line = ((await send(who, 'GET', `/api/routines/${r.id}/runs`)).body.runs as { chatId?: string; summary?: string }[])[0]
      const last = (await list(who)).routines.find(x => x.id === r.id)!.last as { result: string; summary?: string }
      // Never in the shared words: the result line reads as any finished run's.
      expect(last.result).toBe('It finished')
      expect(line.summary).toBe(line.chatId === undefined ? undefined : 'Sent 1 notice')
      expect(last.summary).toBe(line.chatId === undefined ? undefined : 'Sent 1 notice')
      return line.chatId
    }
    const others = [{ name: 'member', p: person(SAM) }, { name: 'admin', p: person(ADMIN, 'admin') }]
    try {
      // Everyone's connection and another member's personal one leave the report the team's.
      await db.batch([connect('rtpteam', null), connect('rtpsam', SAM)])
      for (const who of [person(ALEX), ...others.map(o => o.p)]) {
        expect((await read(who, r.id, chatId)).status).toBe(200)
        expect(await lineChat(who)).toBe(chatId)
      }
      // The creator's own (still listed, then removed), or one the copy isn't told the owner of yet: only the creator reads it.
      const onlyCreator = async () => {
        expect((await read(person(ALEX), r.id, chatId)).status).toBe(200)
        expect(await lineChat(person(ALEX))).toBe(chatId)
        for (const { name, p } of others) {
          expect(await read(p, r.id, chatId), name).toEqual(NOT_FOUND)
          expect(await lineChat(p), name).toBeUndefined()
        }
      }
      await connect('rtpalex', ALEX).run()
      await onlyCreator()
      await db.prepare("UPDATE tool_connections SET removed = 'removed', removed_at_ms = 1 WHERE slug = 'rtpalex'").run()
      await onlyCreator()
      await db.batch([db.prepare("DELETE FROM tool_connections WHERE slug = 'rtpalex'"), connect('rtpwho', null, { known: 0 })])
      await onlyCreator()
      // A system routine acts with no personal connection, so a connection whose owner isn't known yet hides nothing.
      const sys = await insertRoutine(routine({ creator_id: 'm_system', checked_until_ms: NOW }))
      const sysChat = `rc_${sys.id.slice(3)}`
      await insertSlot({ routine_id: sys.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: 'm_system', chat_id: sysChat, turn_id: `t_${sysChat.slice(3)}`, run_id: `r_${sysChat.slice(3)}` })
      await db.batch([chat(sysChat, 'm_system'), said(sysChat, 0, 'user', 'Check stock'), said(sysChat, 1, 'agent', 'All fine.')])
      for (const who of [person(ALEX), ...others.map(o => o.p)]) {
        expect((await read(who, sys.id, sysChat)).status).toBe(200)
        expect(((await send(who, 'GET', `/api/routines/${sys.id}/runs`)).body.runs as { chatId?: string }[])[0].chatId).toBe(sysChat)
      }
    } finally {
      await db.prepare("DELETE FROM tool_connections WHERE slug LIKE 'rtp%'").run()
    }
  })

  it("a deleted routine's run still opens for whoever could read it, named as deleted, once it's removed for good too", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const chatId = `rc_${r.id.slice(3)}`
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: chatId, turn_id: `t_${chatId.slice(3)}`, run_id: `r_${chatId.slice(3)}` })
    await db.batch([chat(chatId, 'm_system'), said(chatId, 0, 'user', 'Check stock'), said(chatId, 1, 'agent', 'Two items are low.')])
    expect((await read(person(SAM), r.id, chatId)).body).not.toHaveProperty('deletedRoutine')
    const report = { status: 200, body: { messages: [{ part: { text: 'Two items are low.' } }, { text: 'Check stock' }], deletedRoutine: { name: r.name } } }
    try {
      for (const purgedAt of [null, NOW]) {
        await db.prepare('UPDATE routines SET deleted_at_ms = ?, purged_at_ms = ? WHERE id = ?').bind(NOW, purgedAt, r.id).run()
        for (const who of [person(ALEX), person(SAM), person(ADMIN, 'admin')]) expect(await read(who, r.id, chatId)).toMatchObject(report)
        await connect('rtdalex', ALEX).run()
        expect(await read(person(ALEX), r.id, chatId)).toMatchObject(report)
        for (const who of [person(SAM), person(ADMIN, 'admin')]) expect(await read(who, r.id, chatId)).toEqual(NOT_FOUND)
        await db.prepare("DELETE FROM tool_connections WHERE slug = 'rtdalex'").run()
      }
    } finally {
      await db.prepare("DELETE FROM tool_connections WHERE slug = 'rtdalex'").run()
    }
  })

  it("refuses a chat that isn't a started run of this routine, and sending in a run's chat stays 404", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const other = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const run = `rc_${r.id.slice(3)}`, notStarted = `rc_ns${r.id.slice(5)}`, mine = `c_${r.id.slice(3)}`, orphan = `rc_or${r.id.slice(5)}`
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: run, turn_id: `t_${run}` })
    await insertSlot({ routine_id: r.id, local_date: '2026-06-02', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: notStarted, state: 'claimed', started_at_ms: null, ended_at_ms: null, outcome: null })
    // A slot row naming a person's chat: the run rule must not admit it, not even for that person.
    await insertSlot({ routine_id: r.id, local_date: '2026-06-03', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: mine, turn_id: `t_${mine}` })
    await db.batch([chat(run, 'm_system'), chat(notStarted, 'm_system'), chat(mine, ALEX), chat(orphan, 'm_system')])
    for (const who of [person(ALEX), person(SAM), person(ADMIN, 'admin')]) {
      for (const [id, chatId] of [[r.id, notStarted], [r.id, mine], [r.id, orphan], [other.id, run], ['rt_OtherBrandAAAAAAAAAAAA', run], ['nope', run], [r.id, 'bad id']]) {
        expect(await read(who, id, encodeURIComponent(chatId)), `${id} ${chatId}`).toEqual(NOT_FOUND)
      }
      // Read-only: the chat itself (route 24) and sending in it (route 29) answer as any chat that isn't yours.
      expect(await send(who, 'GET', `/api/chats/${run}`)).toEqual(NOT_FOUND)
      expect(await send(who, 'POST', `/api/chats/${run}/turns`, { clientTurnKey: 'send-key-0001', text: 'hi', model: 'sonnet' })).toEqual(NOT_FOUND)
    }
    expect(await send(person(ALEX), 'GET', `/api/routines/${r.id}/runs/${run}?cursor=nope`)).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
  })

  it("lists the cards the run asked for that the reader sees on Approvals; a card names its run's chat only to one who may read it", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const run = `rc_${r.id.slice(3)}`
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: ALEX, chat_id: run, turn_id: `t_${run.slice(3)}`, run_id: `r_${run.slice(3)}` })
    const mine = `c_${r.id.slice(3)}`
    await db.batch([chat(run, 'm_system'), chat(mine, ALEX), card('ac_RoutineRunCardAAAAAAAA', { chatId: run }), card('ac_PersonChatCardAAAAAAAA', { chatId: mine, origin: 'chat' })])
    const approvals = async (who: Principal) => ((await read(who, r.id, run)).body.approvals as { id: string; routineRun?: unknown }[])
    const runAt = { iso: new Date(NOW - MIN).toISOString(), ms: NOW - MIN }
    const fromRun = { routineId: r.id, routineName: r.name, runChatId: run, runAt }
    try {
      // The asker (the routine's maker) and an Admin see it, with its run; a Member who neither asked nor approves doesn't.
      expect(await approvals(person(ALEX))).toMatchObject([{ id: 'ac_RoutineRunCardAAAAAAAA', routineRun: fromRun }])
      expect(await approvals(person(ADMIN, 'admin'))).toMatchObject([{ id: 'ac_RoutineRunCardAAAAAAAA', routineRun: fromRun }])
      expect(await approvals(person(SAM))).toEqual([])
      // It waited for an answer; one that went out on an Always allow says nobody was asked.
      expect((await approvals(person(ALEX)))[0]).not.toHaveProperty('unasked')
      await db.prepare("UPDATE outbox_actions SET verdict = 'run', state = 'sent', approved_by = 'grant:pg_1' WHERE id = 'ac_RoutineRunCardAAAAAAAA'").run()
      expect(await approvals(person(ALEX))).toMatchObject([{ id: 'ac_RoutineRunCardAAAAAAAA', state: 'sent', unasked: true }])
      await db.prepare("UPDATE outbox_actions SET verdict = 'exact', state = 'waiting', approved_by = NULL WHERE id = 'ac_RoutineRunCardAAAAAAAA'").run()
      // On Approvals: the routine's card names its run, a person's chat card names none.
      const listed = (await send(person(ALEX), 'GET', '/api/actions')).body.items as { id: string; routineRun?: unknown }[]
      expect(listed.find(c => c.id === 'ac_RoutineRunCardAAAAAAAA')!.routineRun).toEqual(fromRun)
      expect(listed.find(c => c.id === 'ac_PersonChatCardAAAAAAAA')!.routineRun).toBeUndefined()
      // The maker holds a personal connection: an Admin still sees the card and its routine, never the run's chat.
      await connect('rtcalex', ALEX).run()
      const asAdmin = (await send(person(ADMIN, 'admin'), 'GET', '/api/actions')).body.items as { id: string; routineRun?: unknown }[]
      expect(asAdmin.find(c => c.id === 'ac_RoutineRunCardAAAAAAAA')!.routineRun).toEqual({ routineId: r.id, routineName: r.name, runAt })
      expect(await read(person(ADMIN, 'admin'), r.id, run)).toEqual(NOT_FOUND)
      expect(await approvals(person(ALEX))).toMatchObject([{ id: 'ac_RoutineRunCardAAAAAAAA', routineRun: fromRun }])
    } finally {
      await db.batch([db.prepare("DELETE FROM tool_connections WHERE slug = 'rtcalex'"), db.prepare("DELETE FROM outbox_actions WHERE id IN ('ac_RoutineRunCardAAAAAAAA', 'ac_PersonChatCardAAAAAAAA')")])
    }
  })
})

// The Routines page's own facts (route 52) and a run's line (route 86) as each viewer reads them. Ways it can fail:
//  1. a built-in check isn't marked, or a team routine names no maker; the later times' own days are lost;
//  2. `drafts` says yes for a routine none of whose runs drafted, or no after one did;
//  3. the maker's own sign-ins aren't named, or are named past their tool names;
//  4. a private run tells a teammate it was quiet, its summary or how long it took, or isn't marked private; the maker
//     loses any of them;
//  5. an open question shows its words or an answer, names the wrong person, or a closed one still shows.
describe("routes 52 and 86: a routine's maker, drafts, sign-ins, quiet and private runs, and open questions", () => {
  const lineOf = async (p: Principal, id: string) => ((await send(p, 'GET', `/api/routines/${id}/runs`)).body.runs as Record<string, any>[])[0]
  const started = (r: { id: string }, chatId: string, over: Record<string, unknown> = {}) => insertSlot({
    routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - 10 * MIN, creator_id: ALEX, chat_id: chatId, turn_id: `t_${chatId.slice(3)}`, run_id: `r_${chatId.slice(3)}`, ...over,
  })

  it('marks a built-in check, names a team routine\'s maker, keeps the later times\' days, and says drafts once a run drafted', async () => {
    const sys = await insertRoutine(routine({
      origin: 'system', prompt_ref: Object.keys(SYSTEM_ROUTINE_DESCRIPTIONS)[0], creator_id: 'm_system', checked_until_ms: NOW, hour: 7, minute: 30, more_times: '11:30,14:00,18:00', more_days_mask: 31,
    }))
    const team = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const seen = async () => (await list(person(SAM))).routines
    expect((await seen()).find(r => r.id === sys.id)).toMatchObject({ builtIn: true, by: 'Inhouse', moreDaysMask: 31, drafts: false })
    const mine = (await seen()).find(r => r.id === team.id)!
    expect(mine).toMatchObject({ by: 'Test person', drafts: false })
    expect(mine).not.toHaveProperty('builtIn')
    expect(mine).not.toHaveProperty('moreDaysMask')
    const run = `rc_${team.id.slice(3)}`
    await started(team, run)
    await card('ac_DraftsCardAAAAAAAAAAAA', { chatId: run }).run()
    try {
      expect((await seen()).find(r => r.id === team.id)!.drafts).toBe(true)
      // A write's answer carries the same facts.
      expect((await send(person(ALEX), 'PUT', `/api/routines/${team.id}/enabled`, { on: false, ifRev: 1 })).body.routine).toMatchObject({ by: 'Test person', drafts: true })
    } finally {
      await db.prepare("DELETE FROM outbox_actions WHERE id = 'ac_DraftsCardAAAAAAAAAAAA'").run()
    }
  })

  it("a maker's own sign-in makes their runs private: teammates and Admins see who and when, never quiet, a summary or a timing", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const run = `rc_${r.id.slice(3)}`
    const slot = await started(r, run, { quiet: 1, duration_ms: 3 * MIN, summary_text: 'Sent 1 notice' })
    await db.prepare('UPDATE routines SET last_slot_key = ? WHERE id = ?').bind(slot.slot_key, r.id).run()
    try {
      // No personal connection: everyone reads the run, quiet and timed.
      for (const who of [person(ALEX), person(SAM)]) expect(await lineOf(who, r.id)).toMatchObject({ chatId: run, quiet: true, durationMs: 3 * MIN, summary: 'Sent 1 notice' })
      await db.batch([connect('rtxgorgias', ALEX, { name: 'Gorgias' }), connect('rtxslack', ALEX, { name: 'Slack' }), connect('rtxsam', SAM, { name: 'Shopify' })])
      // The maker still reads it all.
      expect(await lineOf(person(ALEX), r.id)).toMatchObject({ chatId: run, quiet: true, durationMs: 3 * MIN })
      expect(await lineOf(person(ALEX), r.id)).not.toHaveProperty('privateTo')
      for (const who of [person(SAM), person(ADMIN, 'admin')]) {
        const line = await lineOf(who, r.id)
        expect(line.privateTo).toBe('Test person')
        for (const k of ['chatId', 'quiet', 'durationMs', 'summary']) expect(line, k).not.toHaveProperty(k)
        const def = (await list(who)).routines.find(x => x.id === r.id)!
        // Other viewers (Admins included) never learn the names of the maker's personal connections.
        expect(def.personal).toEqual({ by: 'Test person', tools: [] })
        expect(def.last).toMatchObject({ privateTo: 'Test person' })
        expect(def.last).not.toHaveProperty('summary')
      }
      const makerDef = (await list(person(ALEX))).routines.find(x => x.id === r.id)!
      expect(makerDef.personal).toEqual({ by: 'Test person', tools: ['Gorgias', 'Slack'] })
      expect(makerDef.last).not.toHaveProperty('privateTo')
    } finally {
      await db.prepare("DELETE FROM tool_connections WHERE slug LIKE 'rtx%'").run()
    }
  })

  it('a run with an open question says who it waits on, to everyone, and never its words; an answered one says nothing', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const run = `rc_${r.id.slice(3)}`
    await started(r, run)
    // The run's chat is the routine principal's, so the next test's fresh start clears its questions.
    await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 0, 0)').bind(run, 'm_system', run).run()
    const ask = (id: string, askedOf: string, state: 'open' | 'answered' = 'open') => db.prepare(
      `INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by, answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'Which supplier should I email?', '["Northfield","Alder"]', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, run, `t_${run.slice(3)}`, `tu_${id}`, askedOf, askedOf === 'admins' ? 'admins' : 'creator', state,
      state === 'answered' ? 'Northfield' : null, state === 'answered' ? askedOf : null, state === 'answered' ? NOW : null, NOW - MIN, NOW + 600 * MIN, state === 'answered' ? NOW : null)
    await ask('q_AnsweredAAAAAAAAAAAAAA', ALEX, 'answered').run()
    expect(await lineOf(person(SAM), r.id)).not.toHaveProperty('openQuestion')
    await ask('q_OpenToAlexAAAAAAAAAAAA', ALEX).run()
    expect((await lineOf(person(ALEX), r.id)).openQuestion).toEqual({ isSelf: true })
    for (const who of [person(SAM), person(ADMIN, 'admin')]) {
      const got = await send(who, 'GET', `/api/routines/${r.id}/runs`)
      expect(got.body.runs[0].openQuestion).toEqual({ isSelf: false, waitingOn: 'Test person' })
      expect(JSON.stringify(got.body)).not.toMatch(/supplier|Northfield|Alder/)
    }
    // Asked of any Admin (the maker left): an Admin is asked, a Member reads that an admin is.
    await db.prepare("UPDATE questions SET state = 'closed', ended_at_ms = ? WHERE id = 'q_OpenToAlexAAAAAAAAAAAA'").bind(NOW).run()
    await ask('q_OpenToAdminsAAAAAAAAAA', 'admins').run()
    expect((await lineOf(person(ADMIN, 'admin'), r.id)).openQuestion).toEqual({ isSelf: true, admins: true })
    expect((await lineOf(person(SAM), r.id)).openQuestion).toEqual({ isSelf: false, admins: true })
    // Route 52's row line says the same on its last run, to every viewer, never its words.
    await db.prepare('UPDATE routines SET last_slot_key = (SELECT slot_key FROM routine_slots WHERE chat_id = ?) WHERE id = ?').bind(run, r.id).run()
    expect((await list(person(ADMIN, 'admin'))).routines.find(x => x.id === r.id)!.last).toMatchObject({ openQuestion: { isSelf: true, admins: true } })
    const seen = (await list(person(SAM))).routines.find(x => x.id === r.id)!
    expect(seen.last).toMatchObject({ openQuestion: { isSelf: false, admins: true } })
    expect(JSON.stringify(seen)).not.toMatch(/supplier|Northfield|Alder/)
  })

  it('a routine whose newest run never finished says so beside its last finished run, until a newer one ends', async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const listed = async () => (await list(person(SAM))).routines.find(x => x.id === r.id)!
    const last = async (over: Parameters<typeof insertSlot>[0]) => {
      const s = await insertSlot(over)
      await db.prepare('UPDATE routines SET last_slot_key = ? WHERE id = ?').bind(s.slot_key, r.id).run()
      return s
    }
    const never = { creator_id: ALEX, outcome: null, started_at_ms: null, ended_at_ms: null }
    await insertSlot({ ...never, routine_id: r.id, local_date: '2026-05-28', claimed_at_ms: NOW - 6000 * MIN, state: 'refused', reason: 'cap_reached' })
    expect((await listed()).notRun).toEqual({ at: instantOf(NOW - 6000 * MIN), result: 'The spending limit was reached' })
    const ended = await last({ routine_id: r.id, local_date: '2026-05-29', claimed_at_ms: NOW - 4500 * MIN, creator_id: ALEX })
    expect((await listed()).notRun).toBeUndefined()
    // One it skipped because it was off isn't a failure to run.
    await insertSlot({ ...never, routine_id: r.id, local_date: '2026-05-30', claimed_at_ms: NOW - 3000 * MIN, state: 'skipped', reason: 'disabled' })
    expect((await listed()).notRun).toBeUndefined()
    await insertSlot({ ...never, routine_id: r.id, local_date: '2026-05-31', claimed_at_ms: NOW - 1500 * MIN, state: 'missed', reason: 'late' })
    expect(await listed()).toMatchObject({ notRun: { at: instantOf(NOW - 1500 * MIN), result: 'It missed its time' }, last: { at: instantOf(ended.ended_at_ms!) } })
    await last({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - 60 * MIN, creator_id: ALEX })
    expect((await listed()).notRun).toBeUndefined()
  })

  it("a team routine's row carries its last finished run's tools and write, only for a viewer who may read it", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const run = `rc_${r.id.slice(3)}`
    const slot = await started(r, run, { turn_id: 't_LastRunToolsAAAAAAAAAA' })
    await db.prepare('UPDATE routines SET last_slot_key = ? WHERE id = ?').bind(slot.slot_key, r.id).run()
    const call = (n: number, tool: string, decision = 'allow', hook = 'PreToolUse') => db.prepare(
      `INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, tool_use_id, decision, input_bytes, input_sha256, at_ms)
       VALUES ('t_LastRunToolsAAAAAAAAAA', ?, ?, ?, ?, ?, NULL, ?, 1, 'x', ?)`,
    ).bind(n, run, ALEX, hook, tool, decision, NOW)
    await db.batch([
      call(0, 'mcp__apps__shopify_orders_search'),
      call(1, 'mcp__apps__rtxdesk_tickets_search'),
      call(2, 'mcp__inhouse__notification_send'),
      call(3, 'mcp__apps__shopify_orders_search'),
      call(4, 'mcp__apps__shopify_order_get', 'deny'),
      call(5, 'mcp__apps__shopify_order_get', 'allow', 'PostToolUse'),
      call(6, 'mcp__actions__shopify_order_tag_add'),
    ])
    await card('ac_LastRunSlackAAAAAAAAAA', { chatId: run, state: 'sent', verdict: 'ask', accountId: 'slack:workspace', operation: 'slack.channel.post', scopeKey: 'channelId=C1', title: 'Post to #ops-alerts in Slack' }).run()
    await connect('rtxdesk', SAM, { name: 'Desk' }).run()
    const lastFor = async (who: Principal) => (await list(who)).routines.find(x => x.id === r.id)!.last
    try {
      expect(await lastFor(person(SAM))).toMatchObject({ tools: ['shopify', 'mcp:rtxdesk', 'slack'], write: 'slack' })
      expect(await lastFor(person(ALEX))).toMatchObject({ tools: ['shopify', 'mcp:rtxdesk', 'slack'], write: 'slack' })
      // A write's answer carries the same facts.
      expect((await send(person(ALEX), 'PUT', `/api/routines/${r.id}/enabled`, { on: false, ifRev: 1 })).body.routine.last).toMatchObject({ tools: ['shopify', 'mcp:rtxdesk', 'slack'], write: 'slack' })
      // Another tool write without Slack reads "tools", and only the tools its steps called remain.
      await db.prepare("UPDATE outbox_actions SET operation = 'shopify.order.tag_add' WHERE id = 'ac_LastRunSlackAAAAAAAAAA'").run()
      expect(await lastFor(person(SAM))).toMatchObject({ tools: ['shopify', 'mcp:rtxdesk'], write: 'tools' })
      // A run its maker alone reads keeps its tools and write to the maker.
      await connect('rtxprivate', ALEX, { name: 'Gorgias' }).run()
      expect(await lastFor(person(ALEX))).toMatchObject({ tools: ['shopify', 'mcp:rtxdesk'], write: 'tools' })
      const asSam = await lastFor(person(SAM))
      expect(asSam).toMatchObject({ privateTo: 'Test person' })
      expect(asSam).not.toHaveProperty('tools')
      expect(asSam).not.toHaveProperty('write')
    } finally {
      await db.batch([
        db.prepare("DELETE FROM outbox_actions WHERE id = 'ac_LastRunSlackAAAAAAAAAA'"),
        db.prepare("DELETE FROM tool_calls WHERE turn_id = 't_LastRunToolsAAAAAAAAAA'"),
        db.prepare("DELETE FROM tool_connections WHERE slug IN ('rtxdesk', 'rtxprivate')"),
      ])
    }
  })

  it("an Activity line opens its run's report only for a viewer who may read it", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const run = `rc_${r.id.slice(3)}`
    await started(r, run)
    await db.batch([
      db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 0, 0)').bind(run, 'm_system', run),
      db.prepare(
        `INSERT INTO activity_lines (id, at_ms, kind, min_stage, template, fields_json, actor_id, subject_id, trace, source, source_key)
         VALUES ('a_RoutineRanLineAAAAAAAA', ?, 'read', NULL, 'routine_ran', '{}', NULL, NULL, ?, 'routine-slot', ?)`,
      ).bind(NOW - MIN, `r_${run.slice(3)}`, `${r.id}|ran`),
    ])
    const lineFor = async (p: Principal) => ((await send(p, 'GET', '/api/activity')).body.items as Record<string, any>[]).find(l => l.text === 'Ran a routine' && l.at.ms === NOW - MIN)
    try {
      for (const who of [person(ALEX), person(SAM)]) expect((await lineFor(who))!.run).toEqual({ routineId: r.id, chatId: run })
      await connect('rtxdesk', ALEX, { name: 'Desk' }).run()
      expect((await lineFor(person(ALEX)))!.run).toEqual({ routineId: r.id, chatId: run })
      expect(await lineFor(person(SAM))).not.toHaveProperty('run')
    } finally {
      await db.batch([db.prepare("DELETE FROM tool_connections WHERE slug LIKE 'rtx%'"), db.prepare("DELETE FROM activity_lines WHERE id = 'a_RoutineRanLineAAAAAAAA'")])
    }
  })
})
