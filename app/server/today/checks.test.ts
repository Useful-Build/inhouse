// Today build 2, PR 1: three store checks a day over the migrated test D1, through W2's real `routineEnd` and the real
// store. Ways it can fail, written down first:
//  1. a later check of the same day makes a second card of a kind, or loses the card's first time (`draftedAt`);
//  2. an incomplete later check drops a card it couldn't re-read (rule 4), or keeps one whose area it did read;
//  3. a failed or invalid later check changes what Today shows (rule 5);
//  4. a snooze or "Not a problem" doesn't hold through the day's later checks (rule 6);
//  5. the bell rings for a card already stored that day, or names a later check's finds as the day's first (rule 7);
//  6. `newAt` marks the day's first finds, misses a later one, or marks yesterday's cards;
//  7. `check` names the wrong run's end, or a next time that isn't the schedule's.
// The model test checks a random day of 1 to 3 runs (all 8 kinds, any end order) against an oracle written here from the plan's
// rules, sharing no code with the handler.
import fc from 'fast-check'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { DAY, ROUTINE, SHOPIFY, addSlot as kitSlot, deliverEnd } from './test-kit.ts'
import { itemId } from './ids.ts'
import { todayStore } from './store.ts'

const db = env.DB
const at = (iso: string) => Date.parse(iso)
const MEMBER = 'm_checks_member'

/** The tests' names for the kinds the model reports (low stock is the server's own, server/stock/check.test.ts), and the store areas each is read from (the plan's rule 4 list, written again here). */
const KIND = {
  a: ['late-orders', 'Orders', ['orders']], b: ['oversold', 'Stock', ['products', 'inventory']], c: ['refund-spike', 'Money', ['refunds']],
  e: ['open-returns', 'Orders', ['returns', 'orders']], f: ['unpaid-orders', 'Money', ['orders']],
  g: ['returns-not-restocked', 'Stock', ['returns', 'inventory']], h: ['out-of-stock', 'Stock', ['orders', 'products', 'inventory']],
} as const
type Name = keyof typeof KIND
const NAMES = Object.keys(KIND) as Name[]
const AREAS = ['orders', 'products', 'inventory', 'refunds', 'returns'] as const
const RED = '#b23c22'
const AMBER = '#b97a14'
const SEV = { a: RED, b: RED, c: RED, e: AMBER, f: AMBER, g: AMBER, h: RED } as const
const item = (name: Name, run: number, sev: string = SEV[name]) => ({
  key: KIND[name][0], sev, area: KIND[name][1], title: `Title of ${name}`, sub: `seen by run ${run}`, cost: null, costNote: '', next: 'Look at it',
  found: [], sources: [{ n: '#1001', text: 'x' }], since: null,
})
const nameOfTitle = (t: string) => t.replace('Title of ', '') as Name

/** The day's scheduled times in New York (EDT, UTC-4) as claimed instants. */
const TIMES = [['06:00', '2026-06-01T10:00:00Z'], ['13:00', '2026-06-01T17:00:00Z'], ['18:00', '2026-06-01T22:00:00Z']] as const
const addSlot = (time: string, claimedIso: string) => kitSlot({ time, claimed: at(claimedIso) })
type Slot = Awaited<ReturnType<typeof addSlot>>
const deliver = (s: Slot, structured: unknown, nowMs: number, end: Partial<TurnEndPayload> = {}) =>
  deliverEnd(s, structured, nowMs, { hub: SHOPIFY, connections: { listConnections: async () => ({ ok: true, value: [] }) }, end })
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
    // These cases are written for a day of 06:00, 13:00 and 18:00 runs: the seeded times are the migration test's.
    db.prepare("UPDATE routines SET hour = 6, minute = 0, more_times = '13:00,18:00', catch_up_within_min = 240 WHERE id = ?").bind(ROUTINE),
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

describe('a card that turns urgent after it was set aside', () => {
  it('is back when a later run finds it red, and still there after the next one does; set aside again, it stays away though the next run finds it red once more', async () => {
    const found = async (time: string, sev: string) => {
      const s = await addSlot(time, `2026-06-01T${time}:00-04:00`)
      await deliver(s, { coverage: 'complete', gaps: [], items: [item('a', 0, sev), item('g', 0)] }, s.claimed + 180_000)
    }
    const today = async (time: string) => {
      const t = await read(`2026-06-01T${time}:00-04:00`)
      return { listed: t.items.map(p => nameOfTitle(p.title)), handled: t.handled.map(h => nameOfTitle(h.item.title)), rev: t.aside[await idOf('a')]?.rev ?? 0 }
    }
    const dismiss = async (time: string, ifRev: number) => todayStore({ db }).setAside({ id: await idOf('a'), reason: 'dismissed', ifRev }, { actorId: MEMBER, requestId: `r-${time}`, nowMs: at(`2026-06-01T${time}:00-04:00`) })
    await found('06:00', AMBER)
    expect(await dismiss('07:00', 0)).toHaveProperty('ok')
    await found('08:00', AMBER)
    expect(await today('09:00')).toEqual({ listed: ['g'], handled: ['a'], rev: 1 })
    await found('10:00', RED)
    const back = await today('11:00')
    expect(back).toEqual({ listed: expect.arrayContaining(['a', 'g']) as unknown, handled: [], rev: 1 })
    await found('11:30', RED)
    expect(await today('11:45')).toEqual(back)
    expect(await dismiss('12:00', back.rev)).toHaveProperty('ok')
    await found('13:00', RED)
    expect(await today('14:00')).toEqual({ listed: ['g'], handled: ['a'], rev: 2 })
  })

  /** 06:00 finds the late orders amber and they're dismissed; 10:00 finds them red, so they're back. */
  async function backAt10() {
    const check = async (time: string, structured: unknown) => {
      const s = await addSlot(time, `2026-06-01T${time}:00-04:00`)
      await deliver(s, structured, s.claimed + 180_000)
      return shownNames(`2026-06-01T${time.slice(0, 2)}:50:00-04:00`)
    }
    const late = (sev: string) => ({ coverage: 'complete', gaps: [], items: [item('a', 0, sev), item('g', 0)] })
    await check('06:00', late(AMBER))
    expect(await todayStore({ db }).setAside({ id: await idOf('a'), reason: 'dismissed', ifRev: 0 }, { actorId: MEMBER, requestId: 'r1', nowMs: at('2026-06-01T07:00:00-04:00') })).toHaveProperty('ok')
    expect((await check('10:00', late(RED))).sort()).toEqual(['a', 'g'])
    return { check, late }
  }

  it('goes away again when a later run finds it amber', async () => {
    const { check, late } = await backAt10()
    expect(await check('13:00', late(AMBER))).toEqual(['g'])
  })

  it("stays when a later run can't read its area", async () => {
    const { check } = await backAt10()
    expect((await check('13:00', { coverage: 'incomplete', gaps: ['orders'], items: [item('g', 0)] })).sort()).toEqual(['a', 'g'])
  })

  it('keeps a dismissed red model card hidden when a later run lists different source examples', async () => {
    const run = async (time: string, sources: { n: string; text: string }[]) => {
      const s = await addSlot(time, `2026-06-01T${time}:00-04:00`)
      await deliver(s, { coverage: 'complete', gaps: [], items: [{ ...item('a', 0, RED), sources }] }, s.claimed + 180_000)
    }
    const today = async (time: string) => {
      const t = await read(`2026-06-01T${time}:00-04:00`)
      return { listed: t.items.map(p => nameOfTitle(p.title)), handled: t.handled.map(h => nameOfTitle(h.item.title)), escalated: t.escalatedIds ?? [], rev: t.aside[await idOf('a')]?.rev ?? 0 }
    }
    await run('06:00', [{ n: '#1001', text: 'first' }])
    expect(await todayStore({ db }).setAside({ id: await idOf('a'), reason: 'dismissed', ifRev: 0 }, { actorId: MEMBER, requestId: 'rj-07', nowMs: at('2026-06-01T07:00:00-04:00') })).toHaveProperty('ok')
    await run('08:00', [{ n: '#1002', text: 'different example' }, { n: '#1003', text: 'another example' }])
    expect(await today('08:30')).toEqual({ listed: [], handled: ['a'], escalated: [], rev: 1 })
  })

  it('brings back a dismissed red low-stock card only when a product is newly late, not when one is only due', async () => {
    const id = await itemId('low-stock', DAY)
    const line = (variantId: string, orderBy: string | null) => ({
      variantId, sku: variantId, title: variantId, supplier: null, deliveryDays: orderBy === null ? null : 7, minOrder: null, packSize: null, unitCost: null,
      sold: 14, available: 1, onWay: 0, daysLeft: 1, runOut: DAY, orderBy, need: orderBy === null ? null : 10, quantity: null, cost: null, missing: [],
    })
    const card = (lines: ReturnType<typeof line>[]) => ({
      key: 'low-stock', id, sev: RED as '#b23c22', area: 'Stock' as const, title: 'Low stock', sub: '', cost: null, costNote: '', next: 'Order',
      found: [] as [string, string][], sources: [] as { n: string; text: string }[], since: null, foundAt: { iso: '2026-06-01T10:00:00.000Z', ms: at('2026-06-01T10:00:00Z') }, routineRun: 'r',
      reorder: { today: DAY, readAt: { iso: '2026-06-01T10:00:00.000Z', ms: at('2026-06-01T10:00:00Z') }, soldDays: 14, coverDays: 30, lines, total: lines.length },
    })
    const { itemUpsert } = await import('./result.ts')
    const save = async (time: string, lines: ReturnType<typeof line>[]) => {
      const endMs = at(`2026-06-01T${time.slice(0, 2)}:03:00-04:00`)
      const s = await addSlot(time, `2026-06-01T${time}:00-04:00`)
      await itemUpsert(db, { slot_key: s.key, local_date: DAY, claimed_at_ms: s.claimed }, s.runId, card(lines), endMs).run()
      await db.prepare("UPDATE routine_slots SET state = 'ended', ended_at_ms = ? WHERE slot_key = ?").bind(endMs, s.key).run()
    }
    const dismiss = (time: string, ifRev: number) => todayStore({ db }).setAside({ id, reason: 'dismissed', ifRev }, { actorId: MEMBER, requestId: `ls-${time}`, nowMs: at(`2026-06-01T${time}:00-04:00`) })
    const lateDay = '2026-05-31'

    await save('06:00', [line('v1', lateDay), line('v2', DAY)])
    expect(await dismiss('07:00', 0)).toHaveProperty('ok')

    // A newly listed product that is only due (or has no order-by date) stays hidden.
    await save('08:00', [line('v1', lateDay), line('v2', DAY), line('v3', DAY), line('v4', null)])
    expect((await read('2026-06-01T08:30:00-04:00')).items.map(p => p.id)).not.toContain(id)

    // An already-listed product turning late brings the card back without marking it moved up.
    await save('10:00', [line('v1', lateDay), line('v2', lateDay), line('v3', DAY), line('v4', null)])
    const back = await read('2026-06-01T10:30:00-04:00')
    expect(back.items.map(p => p.id)).toContain(id)
    expect(back.escalatedIds).toEqual([])

    // Dismissed again with the same late products, it stays hidden.
    expect(await dismiss('11:00', back.aside[id]!.rev)).toHaveProperty('ok')
    await save('12:00', [line('v1', lateDay), line('v2', lateDay), line('v3', DAY), line('v4', null)])
    expect((await read('2026-06-01T12:30:00-04:00')).items.map(p => p.id)).not.toContain(id)
  })
})

describe('overlapping runs: the one claimed later wins', () => {
  it('a Run now claimed after the 06:00 ends first: it is the first find; the 06:00 ending behind it rings nothing and shows nothing', async () => {
    const early = await addSlot('06:00', '2026-06-01T10:00:00Z')
    const runNow = await addSlot('06:01', '2026-06-01T10:01:00Z')
    await deliver(runNow, { coverage: 'complete', gaps: [], items: [item('a', 1)] }, at('2026-06-01T10:03:00Z'))
    await deliver(early, { coverage: 'complete', gaps: [], items: [item('a', 0), item('b', 0)] }, at('2026-06-01T10:05:00Z'))
    expect(await notices()).toEqual([['morning_check_found', 1]])
    const t = await read('2026-06-01T10:30:00Z')
    expect(t.items.filter(p => !p.id.startsWith('p_check_')).map(p => nameOfTitle(p.title))).toEqual(['a'])
    expect(t.newAt).toEqual({})
  })

  it("an overtaken run stores no finds, so a later check's find of that kind still rings (Fable's low on #939)", async () => {
    const early = await addSlot('06:00', '2026-06-01T10:00:00Z')
    const runNow = await addSlot('06:01', '2026-06-01T10:01:00Z')
    await deliver(runNow, { coverage: 'complete', gaps: [], items: [item('a', 1)] }, at('2026-06-01T10:03:00Z'))
    // The 06:00 ends behind the Run now and found b too: nothing of it is stored.
    await deliver(early, { coverage: 'complete', gaps: [], items: [item('a', 0), item('b', 0)] }, at('2026-06-01T10:05:00Z'))
    expect(await db.prepare('SELECT COUNT(*) AS n FROM today_items WHERE id = ?').bind(await idOf('b')).first<number>('n')).toBe(0)
    expect(await db.prepare('SELECT first_slot_key FROM today_items WHERE id = ?').bind(await idOf('a')).first<string>('first_slot_key')).toBe(runNow.key)
    // The 13:00 finds b: a new id for the day, so the bell rings for it as a later find, and it is marked new.
    const later = await addSlot('13:00', '2026-06-01T17:00:00Z')
    await deliver(later, { coverage: 'complete', gaps: [], items: [item('a', 2), item('b', 2)] }, at('2026-06-01T17:03:00Z'))
    expect(await notices()).toEqual([['morning_check_found', 1], ['check_found_later', 1]])
    expect(Object.keys((await read('2026-06-01T17:30:00Z')).newAt)).toEqual([await idOf('b')])
  })
})

describe('the model: a random day of 1 to 3 runs against the oracle', () => {
  const runArb: fc.Arbitrary<Run & { lateSev: string }> = fc.record({
    kind: fc.constantFrom('complete', 'incomplete', 'failed', 'invalid'),
    found: fc.subarray(NAMES),
    gaps: fc.subarray([...AREAS], { minLength: 1 }),
    lateSev: fc.constantFrom(AMBER, RED), // late orders may be either
  })
  // Runs are claimed at 06:00, 13:00 and 18:00; `ends` is the order they end in (a run claimed earlier may end after a
  // later one, as a Run now beside a scheduled check can).
  const dayArb = fc.array(runArb, { minLength: 1, maxLength: 3 }).chain(runs => fc.record({
    runs: fc.constant(runs),
    ends: fc.shuffledSubarray([...runs.keys()], { minLength: runs.length, maxLength: runs.length }),
    aside: fc.option(fc.record({ name: fc.constantFrom(...NAMES), reason: fc.constantFrom('snoozed' as const, 'dismissed' as const), afterEnd: fc.nat(runs.length - 1) }), { nil: null }),
  }))

  it('never two cards of one kind, carry-forward only for unread areas, set-asides hold, ids stable, newAt and the bell only on later finds', async () => {
    await fc.assert(fc.asyncProperty(dayArb, async day => {
      await db.batch(['today_aside', 'today_items', 'tool_calls', 'routine_slots', 'notice_reads', 'notices', 'activity_lines'].map(t => db.prepare(`DELETE FROM ${t}`)))
      // The oracle, from the rules in words: one stored row per kind and day, which a run claimed later takes over; an
      // incomplete run takes the unread kinds' rows from the newest valid run claimed before it; Today lists the rows of
      // the newest-claimed valid run; the bell rings for ids not stored yet unless a newer-claimed valid run already ended.
      // A card set aside stays hidden until a later check turns it from amber to red, and again if one turns it back.
      const rows = new Map<Name, { slot: number; first: number; sev: string }>()
      const ended: number[] = [] // valid runs, in the order they ended
      const bell: (readonly [string, number])[] = []
      const hidden = new Set<Name>()
      const back = new Set<Name>() // red since it turned, so shown though it was set aside
      const slots = await Promise.all(day.runs.map((_, i) => addSlot(TIMES[i][0], TIMES[i][1])))
      let endMs = 0
      for (const [j, i] of day.ends.entries()) {
        const r = day.runs[i]
        endMs = Math.max(endMs + 60_000, slots[i].claimed + 3 * 60_000)
        const items = r.found.map(x => item(x, i, x === 'a' ? r.lateSev : SEV[x]))
        if (r.kind === 'failed') await deliver(slots[i], null, endMs, { outcome: 'failed', failure: 'session_crashed' })
        else if (r.kind === 'invalid') await deliver(slots[i], { coverage: 'complete', gaps: [], items: [{ ...item('a', i), key: 'stuck-carts' }] }, endMs)
        else await deliver(slots[i], { coverage: r.kind, gaps: r.kind === 'incomplete' ? r.gaps : [], items }, endMs)
        // A run that ends behind a newer-claimed valid run is overtaken: it stores nothing and rings nothing.
        const overtaken = ended.some(k => k > i)
        if ((r.kind === 'complete' || r.kind === 'incomplete') && overtaken) ended.push(i)
        else if (r.kind === 'complete' || r.kind === 'incomplete') {
          const fresh = r.found.filter(x => !rows.has(x))
          if (fresh.length > 0) bell.push([ended.some(k => k < i) ? 'check_found_later' : 'morning_check_found', fresh.length])
          for (const [x, it] of r.found.map((x, n) => [x, items[n]] as const)) {
            const row = rows.get(x)
            if (it.sev !== RED) back.delete(x)
            else if (row !== undefined && row.sev !== RED) back.add(x)
            if (row === undefined) rows.set(x, { slot: i, first: i, sev: it.sev })
            else if (i > row.slot) rows.set(x, { ...row, slot: i, sev: it.sev })
          }
          const before = Math.max(-1, ...ended.filter(k => k < i))
          if (r.kind === 'incomplete' && before >= 0) {
            for (const [x, row] of rows) if (row.slot === before && KIND[x][2].some(a => (r.gaps as string[]).includes(a))) rows.set(x, { ...row, slot: i })
          }
          ended.push(i)
        }
        const shownSlot = Math.max(-1, ...ended)
        const aside = day.aside
        if (aside !== null && aside.afterEnd === j && rows.get(aside.name)?.slot === shownSlot && !hidden.has(aside.name)) {
          const res = await todayStore({ db }).setAside({ id: await idOf(aside.name), reason: aside.reason, ifRev: 0 }, { actorId: MEMBER, requestId: `req-${j}`, nowMs: endMs + 30_000 })
          expect('ok' in res).toBe(true)
          hidden.add(aside.name)
          back.delete(aside.name)
        }
      }
      const shownSlot = Math.max(-1, ...ended)
      const firstOfDay = ended[0]
      const t = await read('2026-06-01T23:30:00Z')
      const items = t.items.filter(p => !p.id.startsWith('p_check_'))
      const names = items.map(p => nameOfTitle(p.title))
      const want = NAMES.filter(x => rows.get(x)?.slot === shownSlot && (!hidden.has(x) || back.has(x)))
      expect(new Set(names).size).toBe(names.length)
      expect([...names].sort()).toEqual(want)
      for (const p of items) {
        expect(p.id).toBe(await idOf(nameOfTitle(p.title)))
        expect(p.sev).toBe(rows.get(nameOfTitle(p.title))!.sev)
      }
      const wantNew = want.filter(x => rows.get(x)!.first !== firstOfDay)
      expect(Object.keys(t.newAt).sort()).toEqual((await Promise.all(wantNew.map(idOf))).sort())
      expect(await notices()).toEqual(bell)
    }), { numRuns: 100 })
  })
})
