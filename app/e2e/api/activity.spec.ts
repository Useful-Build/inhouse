// Activity (P4 W4 route 59, p4-w4.md sections 1 and 3): the append-only line store served as lines rendered at read time from
// a template, its fields and member ids. Written from the brief's tables: who may read (every Member and the Admin, never the
// Inhouse team: one door), what a line says for each template (the fixed texts below, written out here, not read from the code),
// newest first with every line once across pages, a table that never changes a line, and no member name stored. Lines are
// seeded into the test build's local D1 (no route writes one: the producers are the routines, Today and the Library).
// The fixture instants are inside the retention window and older than activity produced during the spec. Skips anywhere but the local build.
import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, allPages, call, expectError, me } from './kit.ts'
import { readSql, writeSql } from './db.ts'
import { BRAND_TZ, P4_ROUTES, retireRoutines, seedRoutine } from './watch-kit.ts'
import { caseFor } from './cases.ts'

const dana = actor('memberA')
const leo = actor('memberB')
const admin = actor('admin')
const inhouse = actor('inhouse')
test.describe.configure({ mode: 'serial' })

const run = randomBytes(6).toString('hex')
const fixtureStart = Date.now() - 60 * 60 * 1000
const AT = (i: number) => fixtureStart + i * 1000
const fixtureTimes = new Set([0, 1, 2, 3, 4, 5, 6].map(AT))
interface Line { at: { ms: number }; kind: string; text: string; who: string; why: string; result: string; actorId?: string; minStage?: number; trace?: string }
let danaId: string
let leoId: string

function seed(i: number, template: string, source: string, kind: string, fields: object, actor: string | null, trace: string | null = null) {
  writeSql(
    'INSERT INTO activity_lines (id, at_ms, kind, template, fields_json, actor_id, trace, source, source_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    `al_e2e_${run}_${i}`, AT(i), kind, template, JSON.stringify(fields), actor, trace, source, `e2e-${run}-${i}`,
  )
}

const TRACE = 'r_e2eTraceAAAAAAAAAAAAAA'
const RUN_CHAT = `rc_e2eAct${run}`

test.beforeAll(async ({ request }) => {
  danaId = (await me(request, dana)).memberId
  leoId = (await me(request, leo)).memberId
  // Line 1 is a run of Dana's routine: its slot (keyed as the line is) names the run, in the routine principal's chat.
  // One door: only Dana, the routine's creator, is given its trace (route 33's rule).
  const routineId = seedRoutine({ creatorId: danaId, hour: 6, minute: 0, instruction: 'scenario:hello E2E activity', need: 0 })
  writeSql('UPDATE routines SET enabled = 0 WHERE id = ?', routineId)
  writeSql("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'E2E activity run', ?, ?)", RUN_CHAT, AT(1), AT(1))
  writeSql(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, started_at_ms, ended_at_ms, run_id, outcome)
     VALUES (?, ?, 'scheduled', '2026-06-01', '06:00', ?, ?, ?, 'ended', ?, ?, 'x', '{}', 1, ?, ?, ?, ?, ?, 'done')`,
    `e2e-${run}-1`, routineId, BRAND_TZ, AT(1), AT(1) + 600_000, RUN_CHAT, `rs_e2eact${run}`, danaId, AT(1), AT(1), AT(1) + 60_000, TRACE,
  )
  seed(0, 'routine_made', 'routine', 'change', {}, danaId)
  seed(1, 'routine_ran', 'routine-slot', 'read', {}, null, TRACE)
  seed(2, 'library_uploaded', 'library', 'change', { files: 2 }, leoId)
  seed(3, 'library_uploaded', 'library', 'change', { files: 1 }, danaId)
  seed(4, 'routine_failed', 'routine-slot', 'problem', { code: 'run_failed' }, null)
  seed(5, 'morning_check_ran', 'routine-slot', 'read', { items: 3 }, null)
  seed(6, 'routine_deleted', 'routine', 'change', {}, leoId)
})
test.afterAll(() => {
  if (process.env.E2E_TEST_BUILD_REMOTE) return // nothing was seeded there
  writeSql('DELETE FROM activity_lines WHERE id LIKE ?', `al_e2e_${run}_%`)
  writeSql('DELETE FROM routine_slots WHERE slot_key = ?', `e2e-${run}-1`)
  writeSql('DELETE FROM chats WHERE id = ?', RUN_CHAT)
  retireRoutines()
})

const page = async (request: APIRequestContext, who: typeof dana, query = '') => {
  const r = await call(request, who, 'GET', `/api/activity${query}`)
  expect(r.status, r.text).toBe(200)
  return r.json as { items: Line[]; nextCursor: string | null }
}
/** Every page of the feed, with the seeded lines picked out by their fixture instants. */
const walk = async (request: APIRequestContext, who: typeof dana, limit: number) => {
  const { items, pages } = await allPages<Line>(request, who, '/api/activity', limit)
  return { items, pages, seeded: items.filter(l => fixtureTimes.has(l.at.ms)) }
}

test('without a JWT, or with a garbage one, route 59 is 401 unauthorized', async ({ request }) => {
  const c = caseFor({ method: 'GET', pattern: '/api/activity' })
  expect(P4_ROUTES).toContain('GET /api/activity')
  for (const token of [null, 'not-a-jwt']) expectError(await call(request, dana, 'GET', c.path, { token }), 401, 'unauthorized')
})

test('every Member and the Admin read the same feed, a routine run\'s trace only for its creator; the Inhouse team is refused (one door)', async ({ request }) => {
  const forDana = await walk(request, dana, 100)
  const forLeo = await walk(request, leo, 100)
  const forAdmin = await walk(request, admin, 100)
  expect(forDana.seeded.map(l => l.at.ms)).toEqual([6, 5, 4, 3, 2, 1, 0].map(AT))
  expect(forDana.seeded.find(l => l.at.ms === AT(1))?.trace).toBe(TRACE)
  const noSteps = forDana.seeded.map(({ trace: _t, ...l }) => l)
  expect(forLeo.seeded).toEqual(noSteps)
  expect(forAdmin.seeded).toEqual(noSteps)
  expectError(await call(request, inhouse, 'GET', '/api/activity'), 403, 'forbidden')
})

test('each template reads as its fixed words, with the member named from the members table at read time', async ({ request }) => {
  const byAt = new Map((await walk(request, dana, 100)).seeded.map(l => [l.at.ms, l]))
  expect(byAt.get(AT(0))).toMatchObject({ kind: 'change', text: 'Dana Kim set up a routine', who: 'Dana Kim', why: 'Dana Kim asked for it', result: 'It runs on its schedule', actorId: danaId })
  expect(byAt.get(AT(1))).toMatchObject({ kind: 'read', text: 'Ran a routine', who: 'Your Inhouse agent', why: 'Its time came', result: 'It finished', trace: TRACE })
  expect(byAt.get(AT(1))?.actorId).toBeUndefined()
  expect(byAt.get(AT(2))).toMatchObject({ text: 'Leo Park added 2 files to the Library', who: 'Leo Park', actorId: leoId })
  expect(byAt.get(AT(3))).toMatchObject({ text: 'Dana Kim added 1 file to the Library' })
  expect(byAt.get(AT(4))).toMatchObject({ kind: 'problem', text: 'A routine failed', why: 'It stopped with run_failed', result: 'Nothing was saved' })
  expect(byAt.get(AT(5))).toMatchObject({ text: 'Ran the store check and found 3 things', result: 'Found 3' })
  expect(byAt.get(AT(6))).toMatchObject({ text: 'Leo Park deleted a routine', who: 'Leo Park' })
})

test('paging: every line once across pages, newest first, at any page size; a bad cursor or limit is 400', async ({ request }) => {
  const all = await walk(request, dana, 100)
  for (const limit of [1, 3, 4]) {
    const paged = await walk(request, dana, limit)
    expect(paged.items.map(l => l.at.ms), `limit ${limit}: the same lines in the same order`).toEqual(all.items.map(l => l.at.ms))
    expect(paged.pages).toBe(Math.ceil(all.items.length / limit))
  }
  const ms = all.items.map(l => l.at.ms)
  expect(ms, 'newest first').toEqual([...ms].sort((a, b) => b - a))
  expect(new Set(ms).size, 'no line twice').toBe(ms.length)
  const first = await page(request, dana, '?limit=2')
  expect(first.items).toHaveLength(2)
  expect(first.nextCursor).not.toBeNull()
  for (const q of ['?cursor=not*a*cursor', '?cursor=YWJj', '?limit=0', '?limit=101', '?limit=x', '?other=1']) {
    const r = await call(request, dana, 'GET', `/api/activity${q}`)
    expect(r.status, q).toBe(400)
    expect(r.json.error.code).toBe('invalid')
  }
})

test('the store is append-only: an UPDATE is refused by the table, a repeated source and key leaves one line, and no stored row holds a member\'s name', () => {
  expect(() => writeSql('UPDATE activity_lines SET kind = ? WHERE id = ?', 'problem', `al_e2e_${run}_0`)).toThrow(/append-only/)
  expect(readSql<{ kind: string }>('SELECT kind FROM activity_lines WHERE id = ?', `al_e2e_${run}_0`)[0]!.kind).toBe('change')
  writeSql('INSERT OR IGNORE INTO activity_lines (id, at_ms, kind, template, fields_json, source, source_key) VALUES (?, ?, ?, ?, ?, ?, ?)', `al_e2e_${run}_dup`, AT(99), 'read', 'routine_ran', '{}', 'routine-slot', `e2e-${run}-1`)
  expect(readSql('SELECT id FROM activity_lines WHERE source = ? AND source_key = ?', 'routine-slot', `e2e-${run}-1`)).toHaveLength(1)
  const dump = JSON.stringify(readSql('SELECT template, fields_json, source_key FROM activity_lines'))
  for (const name of ['Dana', 'Kim', 'Leo', 'Park', 'Sam', 'Mercer', '@example.test']) expect(dump, `the stored lines never hold "${name}"`).not.toContain(name)
})
