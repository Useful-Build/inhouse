// Today build 2, PR 1: three store checks a day over the migrated test D1, through W2's real `routineEnd` and the real
// store. Ways it can fail, written down first:
//  1. a later check of the same day makes a second card of a kind, or loses the card's first time (`draftedAt`);
//  2. an incomplete later check drops a card it couldn't re-read (rule 4), or keeps one whose area it did read;
//  3. a failed or invalid later check changes what Today shows (rule 5);
//  4. a snooze or "Not a problem" doesn't hold through the day's later checks (rule 6);
//  5. the bell rings for a card already stored that day, or names a later check's finds as the day's first (rule 7);
//  6. `newAt` marks the day's first finds, misses a later one, or marks yesterday's cards;
//  7. `check` names the wrong run's end, or a next time that isn't the schedule's.
// The model test (6 kinds of run order) checks a random day of 1 to 3 runs against an oracle written here from the plan's
// rules, sharing no code with the handler.
import fc from 'fast-check'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { endTaskId } from '../routines/keys.ts'
import { routineEnd } from '../routines/end.ts'
import { itemId } from './ids.ts'
import { todayStore } from './store.ts'

const db = env.DB
const ROUTINE = 'routine-morning-check'
const DAY = '2026-06-01' // a Monday: 06:00, 13:00 and 18:00 in New York (the default zone)
const at = (iso: string) => Date.parse(iso)
const MEMBER = 'm_checks_member'
const SHOPIFY = { listTools: async () => ({ ok: true as const, value: [{ name: 'orders_list', connector: 'shopify', description: 'x', inputSchema: {} } satisfies ToolInfo] }) }

/** The tests' names for five kinds, and the store areas each is read from (the plan's rule 4 list, written again here). */
const KIND = { a: ['late-orders', 'Orders', ['orders']], b: ['oversold', 'Stock', ['products', 'inventory']], c: ['refund-spike', 'Money', ['refunds']], d: ['low-stock', 'Stock', ['orders', 'products', 'inventory']], e: ['open-returns', 'Orders', ['returns', 'orders']] } as const
type Name = keyof typeof KIND
const NAMES = Object.keys(KIND) as Name[]
const AREAS = ['orders', 'products', 'inventory', 'refunds', 'returns'] as const
const SEV = { a: '#b23c22', b: '#b23c22', c: '#b23c22', d: '#b97a14', e: '#b97a14' } as const
const item = (name: Name, run: number) => ({
  key: KIND[name][0], sev: SEV[name], area: KIND[name][1], title: `Title of ${name}`, sub: `seen by run ${run}`, cost: null, costNote: '', next: 'Look at it',
  found: [], sources: [{ n: '#1001', text: 'x' }], since: null,
})
const nameOfTitle = (t: string) => t.replace('Title of ', '') as Name

/** The day's scheduled times in New York (EDT, UTC-4) as claimed instants. */
const TIMES = [['06:00', '2026-06-01T10:00:00Z'], ['13:00', '2026-06-01T17:00:00Z'], ['18:00', '2026-06-01T22:00:00Z']] as const
let n = 0
async function addSlot(time: string, claimedIso: string, localDate = DAY) {
  const id = ++n
  const key = `${ROUTINE}|${localDate}|${time}`
  const turnId = `t_checks_${id}`
  const claimed = at(claimedIso)
  await db.prepare(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, turn_id)
     VALUES (?, ?, 'scheduled', ?, ?, 'America/New_York', ?, ?, 'started', ?, ?, 'p', '{}', 1, 'm_system', ?, ?)`,
  ).bind(key, ROUTINE, localDate, time, claimed, claimed + 600_000, `rc_checks${id}`, `rs_checks${id}`, claimed, turnId).run()
  await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, ?, 'm_system', 'pre', 'mcp__apps__orders_list', 'allow', 1, 'x', 1)").bind(turnId, `rc_checks${id}`).run()
  return { key, turnId, runId: `r_checks_${id}`, claimed }
}
type Slot = Awaited<ReturnType<typeof addSlot>>
const deliver = (s: Slot, structured: unknown, nowMs: number, e: Partial<TurnEndPayload> = {}) => {
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: structured, ...e }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
  return routineEnd(task, { nowMs, env: { DB: db, HUB: SHOPIFY } as unknown as Env })
}
type Run = { kind: 'complete' | 'incomplete' | 'failed' | 'invalid'; found: Name[]; gaps: (typeof AREAS)[number][] }
async function runAt(i: number, r: Run): Promise<Slot> {
  const [time, iso] = TIMES[i]
  const s = await addSlot(time, iso)
  const endMs = s.claimed + 3 * 60_000
  const items = r.found.map(x => item(x, i))
  if (r.kind === 'failed') await deliver(s, null, endMs, { outcome: 'failed', failure: 'session_crashed' })
  else if (r.kind === 'invalid') await deliver(s, { coverage: 'complete', gaps: [], items: [{ ...item('a', i), key: 'stuck-carts' }] }, endMs)
  else await deliver(s, { coverage: r.kind, gaps: r.kind === 'incomplete' ? r.gaps : [], items }, endMs)
  return s
}
const notices = async () => (await db.prepare("SELECT template, fields_json FROM notices WHERE template IN ('morning_check_found', 'check_found_later') ORDER BY at_ms, rowid").all<{ template: string; fields_json: string }>()).results
  .map(r => [r.template, (JSON.parse(r.fields_json) as { items: number }).items] as const)
const read = (nowIso: string) => todayStore({ db }).read(at(nowIso))
const shownNames = async (nowIso: string) => (await read(nowIso)).items.filter(p => !p.id.startsWith('p_check_')).map(p => nameOfTitle(p.title))
const idOf = (x: Name) => itemId(KIND[x][0], DAY)

beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM today_aside'), db.prepare('DELETE FROM today_items'), db.prepare('DELETE FROM tool_calls'), db.prepare('DELETE FROM routine_slots'),
    db.prepare('DELETE FROM activity_lines'), db.prepare('DELETE FROM notice_reads'), db.prepare('DELETE FROM notices'),
    db.prepare('UPDATE routines SET enabled = 1, deleted_at_ms = NULL WHERE id = ?').bind(ROUTINE),
    db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Name of member', 1)").bind(MEMBER),
  ])
})

describe('rules 1, 2 and 7: one card per kind, its first time kept, the bell only for new ids', () => {
  it('06:00 finds a and b, 13:00 the same two, 18:00 adds c: three cards, two notices, newAt on c only', async () => {
    await runAt(0, { kind: 'complete', found: ['a', 'b'], gaps: [] })
    await runAt(1, { kind: 'complete', found: ['b', 'a'], gaps: [] })
    await runAt(2, { kind: 'complete', found: ['a', 'b', 'c'], gaps: [] })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM today_items').first<number>('n')).toBe(3)
    expect(await notices()).toEqual([['morning_check_found', 2], ['check_found_later', 1]])
    const t = await read('2026-06-01T22:30:00Z')
    expect(t.items.map(p => p.title)).toEqual(['Title of a', 'Title of b', 'Title of c'])
    // The card's words are the newest run's; its time is the first insert's (06:03).
    expect(t.items[0].sub).toBe('seen by run 2')
    expect(t.items[0].draftedAt.ms).toBe(at('2026-06-01T10:03:00Z'))
    expect(t.items[2].draftedAt.ms).toBe(at('2026-06-01T22:03:00Z'))
    expect(t.newAt).toEqual({ [await idOf('c')]: { iso: '2026-06-01T22:03:00.000Z', ms: at('2026-06-01T22:03:00Z') } })
    // `check`: the 18:00 run's end, and the next check Tuesday 06:00.
    expect(t.check).toEqual({ lastAt: { iso: '2026-06-01T22:03:00.000Z', ms: at('2026-06-01T22:03:00Z') }, nextAt: { iso: '2026-06-02T10:00:00.000Z', ms: at('2026-06-02T10:00:00Z') } })
    const first = await db.prepare('SELECT first_slot_key FROM today_items WHERE id = ?').bind(await idOf('a')).first<string>('first_slot_key')
    expect(first).toBe(`${ROUTINE}|${DAY}|06:00`)
  })

  it("a later find on the next day is that day's first: no newAt for yesterday's cards", async () => {
    await runAt(0, { kind: 'complete', found: ['a'], gaps: [] })
    await runAt(1, { kind: 'complete', found: ['a', 'b'], gaps: [] })
    // Tuesday 05:00: today has no run, so Monday's 13:00 run is shown, unmarked.
    const t = await read('2026-06-02T09:00:00Z')
    expect(t.items.map(p => p.title)).toEqual(['Title of a', 'Title of b'])
    expect(t.newAt).toEqual({})
  })

  it('the first valid run of the day sets the mark: after a failed 06:00, the 13:00 finds are not new', async () => {
    await runAt(0, { kind: 'failed', found: [], gaps: [] })
    await runAt(1, { kind: 'complete', found: ['a'], gaps: [] })
    expect((await read('2026-06-01T18:00:00Z')).newAt).toEqual({})
    expect(await notices()).toEqual([['morning_check_found', 1]])
  })
})

describe('rule 4: an incomplete later run keeps what it could not re-read', () => {
  it("06:00 finds a, b and c; 13:00 can't read refunds and finds a: a and c stay, b (read, not found) leaves", async () => {
    await runAt(0, { kind: 'complete', found: ['a', 'b', 'c'], gaps: [] })
    const s13 = await runAt(1, { kind: 'incomplete', found: ['a'], gaps: ['refunds'] })
    expect(await shownNames('2026-06-01T17:30:00Z')).toEqual(['a', 'c'])
    expect(await db.prepare('SELECT slot_key FROM today_items WHERE id = ?').bind(await idOf('c')).first<string>('slot_key')).toBe(s13.key)
    // No new id: no bell for 13:00.
    expect(await notices()).toEqual([['morning_check_found', 3]])
    // 18:00 complete without c: c resolved.
    await runAt(2, { kind: 'complete', found: ['a'], gaps: [] })
    expect(await shownNames('2026-06-01T22:30:00Z')).toEqual(['a'])
  })
})

describe('rules 5 and 6: a failed later run changes nothing; set-asides hold for the day', () => {
  it('a snooze and a dismissal hold through the 13:00 and 18:00 runs; a failed 18:00 leaves the 13:00 cards', async () => {
    await runAt(0, { kind: 'complete', found: ['a', 'b', 'c'], gaps: [] })
    const store = todayStore({ db })
    expect('ok' in await store.setAside({ id: await idOf('a'), reason: 'snoozed', ifRev: 0 }, { actorId: MEMBER, requestId: 'r1', nowMs: at('2026-06-01T11:00:00Z') })).toBe(true)
    expect('ok' in await store.setAside({ id: await idOf('b'), reason: 'dismissed', ifRev: 0 }, { actorId: MEMBER, requestId: 'r2', nowMs: at('2026-06-01T11:00:00Z') })).toBe(true)
    await runAt(1, { kind: 'complete', found: ['a', 'b', 'c'], gaps: [] })
    expect(await shownNames('2026-06-01T17:30:00Z')).toEqual(['c'])
    await runAt(2, { kind: 'failed', found: [], gaps: [] })
    const t = await read('2026-06-01T22:30:00Z')
    expect(t.items.filter(p => !p.id.startsWith('p_check_')).map(p => p.title)).toEqual(['Title of c'])
    expect(t.items.some(p => p.title === "The 6:00 PM check didn't finish")).toBe(true)
    expect(t.check.lastAt?.ms).toBe(at('2026-06-01T17:03:00Z'))
  })
})

describe('the model: a random day of 1 to 3 runs against the oracle', () => {
  const runArb: fc.Arbitrary<Run> = fc.record({
    kind: fc.constantFrom('complete', 'incomplete', 'failed', 'invalid'),
    found: fc.subarray(NAMES),
    gaps: fc.subarray([...AREAS], { minLength: 1 }),
  })
  const dayArb = fc.record({
    runs: fc.array(runArb, { minLength: 1, maxLength: 3 }),
    aside: fc.option(fc.record({ name: fc.constantFrom(...NAMES), reason: fc.constantFrom('snoozed' as const, 'dismissed' as const), afterRun: fc.nat(2) }), { nil: null }),
  })

  it('never two cards of one kind, carry-forward only for unread areas, set-asides hold, ids stable, newAt and the bell only on later finds', async () => {
    await fc.assert(fc.asyncProperty(dayArb, async day => {
      await db.batch(['today_aside', 'today_items', 'tool_calls', 'routine_slots', 'notice_reads', 'notices', 'activity_lines'].map(t => db.prepare(`DELETE FROM ${t}`)))
      // The oracle, from the rules in words.
      const firstRun = new Map<Name, number>()
      let shown: Set<Name> | null = null
      let firstValid: number | null = null
      const bell: (readonly [string, number])[] = []
      const hidden = new Set<Name>()
      for (const [i, r] of day.runs.entries()) {
        await runAt(i, r)
        if (r.kind === 'complete' || r.kind === 'incomplete') {
          const fresh = r.found.filter(x => !firstRun.has(x))
          if (fresh.length > 0) bell.push([firstValid === null ? 'morning_check_found' : 'check_found_later', fresh.length])
          for (const x of fresh) firstRun.set(x, i)
          const carried: Name[] = r.kind === 'incomplete' && shown !== null ? [...shown].filter(x => !r.found.includes(x) && KIND[x][2].some(a => (r.gaps as string[]).includes(a))) : []
          shown = new Set([...r.found, ...carried])
          firstValid ??= i
        }
        const aside = day.aside
        if (aside !== null && aside.afterRun === i && shown?.has(aside.name) && !hidden.has(aside.name)) {
          const res = await todayStore({ db }).setAside({ id: await idOf(aside.name), reason: aside.reason, ifRev: 0 }, { actorId: MEMBER, requestId: `req-${i}`, nowMs: at(TIMES[i][1]) + 4 * 60_000 })
          expect('ok' in res).toBe(true)
          hidden.add(aside.name)
        }
      }
      const t = await read('2026-06-01T23:30:00Z')
      const items = t.items.filter(p => !p.id.startsWith('p_check_'))
      const names = items.map(p => nameOfTitle(p.title))
      const want = NAMES.filter(x => shown?.has(x) && !hidden.has(x))
      expect(new Set(names).size).toBe(names.length)
      expect([...names].sort()).toEqual(want)
      for (const p of items) expect(p.id).toBe(await idOf(nameOfTitle(p.title)))
      const wantNew = want.filter(x => firstRun.get(x) !== firstValid)
      expect(Object.keys(t.newAt).sort()).toEqual((await Promise.all(wantNew.map(idOf))).sort())
      expect(await notices()).toEqual(bell)
    }), { numRuns: 25 })
  })
})
