// Today on the server, end to end over the migrated test D1. The end is the real
// `routineEnd`, the reads and writes are the real store and routes. Ways it can fail, written down first:
//  1. delivery order decides what Today shows: the 06:00 slot and a later Run now, delivered either way round and each
//     twice with disjoint items ({a, b} then {a}), must leave only the newer run's items, `b` never back, nothing doubled;
//  2. the end batch fails once after the handler's reads and the retry doubles an item, or loses one;
//  3. a failed turn's output is saved (even when present), or "not connected" rings the bell, or a `complete` claim with no
//     store call counts as complete;
//  4. dismissing one status card hides a later, different one; a snooze or dismissal outlives or undershoots its day;
//  5. a stale `ifRev` overwrites, a role that shouldn't reach route 58 does, a service token reaches Today at all;
//  6. the migration's routine row is missing (an INSERT OR IGNORE that skipped silently) or lets the check run at a stage;
//  7. (one door) an item offers its run's trace (the Steps link) to a viewer route 33 refuses: a Member on the system
//     routine's run, an Admin on a run its creator isn't, anyone when the run's chat is gone.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { endTaskId } from '../routines/keys.ts'
import { routineEnd } from '../routines/end.ts'
import { routes } from '../routes.ts'
import { intlZone, prevDate } from '../routines/slots.ts'
import { FakeScheduler, wrapD1 } from '../routines/test-kit.ts'
import { todayStore } from './store.ts'
import { SYSTEM_ROUTINE_PROMPTS } from '../routines/prompts.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today.ts'
import type { ProblemKey } from '../../shared/contract/today.ts'

import { addSlot, DAY, hubWith, n, ROUTINE, SHOPIFY, tool } from './test-kit.ts'

const db = env.DB
const at = (iso: string) => Date.parse(iso)
const NOW = at('2026-06-01T15:00:00Z') // 11:00 on June 1 in New York (the default zone)
const MEMBER = 'm_today_member'
const ADMIN = 'm_today_admin'

/** The tests' short names for the problem kinds (the key is the kind): `a` and `b` are two kinds read from different areas. */
const KIND: Record<string, ProblemKey> = { a: 'late-orders', b: 'oversold', c: 'refund-spike', d: 'out-of-stock' }
const keyOf = (name: string): string => KIND[name] ?? name
const item = (name: string, over: Record<string, unknown> = {}) => {
  const key = keyOf(name)
  const kind = PROBLEM_KINDS[key as ProblemKey] ?? { area: 'Orders', sevs: ['#b23c22'] }
  return {
    key, sev: kind.sevs.at(-1), area: kind.area, title: `Title of ${name}`, sub: 'sub', cost: { minor: 100, currency: 'USD' }, costNote: 'at risk', next: 'Do the next thing',
    found: [['Late orders', '4']], sources: [{ n: '#1042', text: 'Placed 9 days ago' }], since: '2026-05-30T09:00:00-04:00', ...over,
  }
}
const result = (keys: string[], over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items: keys.map(k => item(k)), ...over })

/** What `routine-end` scheduled (the figures task after the check). */
const scheduler = new FakeScheduler()
const deliver = (s: { key: string; turnId: string; runId: string }, structured: unknown, nowMs: number, e: Partial<TurnEndPayload> = {}, hub: { listTools: () => Promise<unknown> } = SHOPIFY, d1: D1Database = db) => {
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: structured, ...e }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
  return routineEnd(task, { nowMs, env: { DB: d1, HUB: hub, HUB_CONNECT: { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) } } as unknown as Env, scheduler, agent: { changed: () => {} } })
}

const titles = async (nowMs = NOW) => (await todayStore({ db }).read(nowMs)).items.map(i => i.title)
const rowCount = async () => (await db.prepare('SELECT COUNT(*) AS n FROM today_items').first<number>('n'))!
const slotRow = (key: string) => db.prepare('SELECT state, failure, result_text FROM routine_slots WHERE slot_key = ?').bind(key).first<{ state: string; failure: string | null; result_text: string | null }>()

/** The routine row as the migrations leave it, read before the cases below move it. */
let seeded: Record<string, unknown> | null = null

beforeAll(async () => {
  const m = (id: string, role: string) => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(id, role, `Name of ${id}`)
  seeded = await db.prepare('SELECT * FROM routines WHERE id = ?').bind(ROUTINE).first<Record<string, unknown>>()
  await db.batch([
    m(MEMBER, 'member'), m(ADMIN, 'admin'),
    // These cases are written for a day of 06:00, 13:00 and 18:00 runs: the seeded times are the migration test's.
    db.prepare("UPDATE routines SET hour = 6, minute = 0, more_times = '13:00,18:00', catch_up_within_min = 240 WHERE id = ?").bind(ROUTINE),
  ])
})
beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM today_aside'), db.prepare('DELETE FROM today_items'), db.prepare('DELETE FROM tool_calls'),
    db.prepare('DELETE FROM routine_slots'), db.prepare('DELETE FROM activity_lines'), db.prepare('DELETE FROM notice_reads'), db.prepare('DELETE FROM notices'), db.prepare('UPDATE routines SET enabled = 1, deleted_at_ms = NULL WHERE id = ?').bind(ROUTINE),
  ])
})

describe('the migration', () => {
  it("makes the system routine row (0221), moved by 0900: every day at 06:00, weekdays also 13:00 and 18:00, every stage, catch up for four hours, with a prompt ref that has a prompt", async () => {
    const r = seeded
    expect(r).toMatchObject({
      origin: 'system', kind: 'morning_check', name: 'Store check', prompt_ref: 'morning-check', days_mask: 127, hour: 7, minute: 30, missed: 'catch_up',
      more_times: '11:30,14:00,18:00', more_days_mask: 31, month_day: null, catch_up_within_min: 120, need: 0, enabled: 1, creator_id: 'm_system', rev: 1,
    })
    expect(r!.checked_until_ms).toBeGreaterThan(1_700_000_000_000)
    expect(Object.hasOwn(SYSTEM_ROUTINE_PROMPTS, r!.prompt_ref as string)).toBe(true)
  })
})

describe('a morning check moved to a day of the month (S-44)', () => {
  it('the store reads month_day: the not-run card shows on its day only, whatever the weekday mask says', async () => {
    const set = (days: number, monthDay: number | null) => db.prepare('UPDATE routines SET days_mask = ?, month_day = ? WHERE id = ?').bind(days, monthDay, ROUTINE).run()
    try {
      // Monday 2026-06-08 at 12:00 EDT, past 06:10 with no slot: a daily check owes the card; one monthly on the 1st doesn't.
      const monday = at('2026-06-08T16:00:00Z')
      await set(127, null)
      expect(await titles(monday)).toEqual(["The store check hasn't run today"])
      await set(1, 1)
      expect(await titles(monday)).toEqual([])
      // The 1st itself (a Monday this month), past the deadline: the card.
      expect(await titles(at('2026-06-01T16:00:00Z'))).toEqual(["The store check hasn't run today"])
    } finally {
      await set(127, null)
    }
  })
})

describe('order, not delivery', () => {
  // The rows stored: `a` once, and `b` only when the 06:00 ends before the newer run (a run that
  // ends behind a newer-claimed valid run is overtaken and stores nothing).
  const orders: [string, (a: () => Promise<unknown>, b: () => Promise<unknown>) => Promise<void>, number][] = [
    ['the 06:00 result first', async (a, b) => { await a(); await b() }, 2],
    ['the Run now result first', async (a, b) => { await b(); await a() }, 1],
    ['each twice, interleaved', async (a, b) => { await a(); await b(); await a(); await b() }, 2],
    ['each twice, the newer first', async (a, b) => { await b(); await a(); await b(); await a() }, 1],
  ]
  for (const [name, run, rows] of orders) {
    it(`${name}: Today shows the newer run's items only`, async () => {
      const morning = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
      const manual = await addSlot({ claimed: at('2026-06-01T14:00:00Z'), kind: 'manual' })
      await run(
        () => deliver(morning, result(['a', 'b']), at('2026-06-01T10:03:00Z')),
        () => deliver(manual, result(['a']), at('2026-06-01T14:02:00Z')),
      )
      expect(await titles()).toEqual(['Title of a'])
      // `a` is one row, reported by the newer slot; `b`, when stored, stays under the older slot and is never listed.
      expect(await rowCount()).toBe(rows)
      expect((await db.prepare('SELECT slot_key FROM today_items WHERE key = ?').bind(keyOf('a')).first<string>('slot_key'))).toBe(manual.key)
    })
  }

  it('a manual run with no scheduled slot that day fills Today', async () => {
    const manual = await addSlot({ claimed: at('2026-06-01T14:00:00Z'), kind: 'manual' })
    await deliver(manual, result(['a', 'b']), at('2026-06-01T14:02:00Z'))
    expect(await titles()).toEqual(['Title of a', 'Title of b'])
  })
  it('saves the item with its fixed fields: id from key and date, the run as its trace, since parsed, a bad since null', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, { coverage: 'complete', gaps: [], items: [item('a'), item('b', { since: 'last Tuesday' })] }, at('2026-06-01T10:03:00Z'))
    const rows = (await db.prepare('SELECT id, key, local_date, run_id, item_json FROM today_items ORDER BY rowid').all<{ id: string; key: string; local_date: string; run_id: string; item_json: string }>()).results
    expect(rows.map(r => [r.key, r.local_date, r.run_id])).toEqual([[keyOf('a'), DAY, s.runId], [keyOf('b'), DAY, s.runId]])
    const [a, b] = rows.map(r => JSON.parse(r.item_json))
    expect(a).toMatchObject({ id: rows[0].id, routineRun: s.runId, since: { iso: '2026-05-30T13:00:00.000Z', ms: at('2026-05-30T13:00:00Z') }, foundAt: { ms: at('2026-06-01T10:03:00Z') } })
    expect(b.since).toBeNull()
    expect(await slotRow(s.key)).toEqual({ state: 'ended', failure: null, result_text: 'found 2 things' })
  })
  it('writes its Activity line (the slot\'s, once) and one bell notice for the team (once, whatever the deliveries)', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(['a', 'b']), at('2026-06-01T10:03:00Z'))
    await deliver(s, result(['a', 'b']), at('2026-06-01T10:04:00Z'))
    const lines = (await db.prepare("SELECT template, fields_json, trace FROM activity_lines WHERE source = 'routine-slot' AND source_key = ?").bind(s.key).all<{ template: string; fields_json: string; trace: string }>()).results
    expect(lines).toEqual([{ template: 'morning_check_ran', fields_json: '{"items":2}', trace: s.runId }])
    const notices = (await db.prepare("SELECT audience, template, fields_json, link_json FROM notices WHERE template = 'morning_check_found' AND id LIKE 'mc_%'").all<{ audience: string; fields_json: string; link_json: string }>()).results
    expect(notices.filter(x => x.fields_json === '{"items":2}')).toEqual([{ audience: 'team', template: 'morning_check_found', fields_json: '{"items":2}', link_json: '{"to":"page","page":"today"}' }])
  })
  it('zero items: complete, no notice, an empty list', async () => {
    const before = (await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template = 'morning_check_found'").first<number>('n'))!
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result([]), at('2026-06-01T10:03:00Z'))
    expect((await slotRow(s.key))?.result_text).toBe('found 0 things')
    expect(await titles()).toEqual([])
    expect((await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template = 'morning_check_found'").first<number>('n'))!).toBe(before)
  })
})

describe('partial failure', () => {
  it('an end batch that fails once after the handler\'s reads, re-delivered, leaves each item exactly once', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    let failed = false
    const wrapped = wrapD1(db, async kind => {
      if (kind === 'batch' && !failed) {
        failed = true
        throw new Error('the batch failed once')
      }
    })
    await expect(deliver(s, result(['a', 'b']), at('2026-06-01T10:03:00Z'), {}, SHOPIFY, wrapped.db)).rejects.toThrow('the batch failed once')
    expect(await rowCount()).toBe(0)
    expect((await slotRow(s.key))?.state).toBe('started')
    await deliver(s, result(['a', 'b']), at('2026-06-01T10:04:00Z'), {}, SHOPIFY, wrapped.db)
    expect(await rowCount()).toBe(2)
    expect(await titles()).toEqual(['Title of a', 'Title of b'])
  })
})

describe('what is never saved', () => {
  it('a failed turn\'s structured output, present or not, saves nothing and says run_failed', async () => {
    for (const e of [{ outcome: 'failed' as const, failure: 'structured_output' }, { outcome: 'stopped' as const }, { outcome: 'interrupted' as const }, { outcome: 'cancelled' as const, failure: 'pause' }]) {
      const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') + n, kind: 'manual' })
      await deliver(s, result(['a']), at('2026-06-01T10:03:00Z'), e)
      expect(await rowCount()).toBe(0)
      const row = await slotRow(s.key)
      expect(row?.state).toBe('ended')
      expect(row?.failure).toBe(e.failure ?? 'run_failed')
      expect(row?.result_text).toBe("didn't finish")
    }
  })
  it('a clean end with no structured output is run_failed', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, null, at('2026-06-01T10:03:00Z'))
    expect((await slotRow(s.key))?.failure).toBe('run_failed')
  })
  it('a structurally wrong result saves nothing and says invalid_result; a cosmetic overrun still saves', async () => {
    const wrong = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(wrong, { coverage: 'complete', gaps: [], items: [item('a', { cost: { minor: 1.5, currency: 'USD' } })] }, at('2026-06-01T10:03:00Z'))
    expect(await rowCount()).toBe(0)
    expect((await slotRow(wrong.key))?.failure).toBe('invalid_result')
    const long = await addSlot({ claimed: at('2026-06-01T11:00:00Z'), kind: 'manual' })
    await deliver(long, result(['a'], { items: [item('a', { title: 'x'.repeat(130) })] }), at('2026-06-01T11:03:00Z'))
    expect(await titles()).toEqual([`${'x'.repeat(119)}…`])
  })
  it('a currency that is not the brand\'s saves the item with its cost null (zero in the brand\'s currency, no note)', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, { coverage: 'complete', gaps: [], items: [item('a', { cost: { minor: 1, currency: 'GBP' } })] }, at('2026-06-01T10:03:00Z'))
    expect((await slotRow(s.key))?.failure).toBeNull()
    expect(await titles()).toEqual(['Title of a'])
    const [it] = (await todayStore({ db }).read(NOW)).items
    expect(it.cost).toEqual({ minor: 0, currency: 'USD' })
    expect(it.costNote).toBe('')
  })

  it('no store connected (an empty tool list, or not_configured): no statements, a quiet failure and no bell for it', async () => {
    const bell = async () => (await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template IN ('routine_failed', 'morning_check_found')").first<number>('n'))!
    const before = await bell()
    for (const hub of [hubWith([]), hubWith([tool('other')]), { listTools: async () => ({ ok: false as const, error: { code: 'not_configured', message: 'x' } }) }]) {
      const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') + n, kind: 'manual' })
      await deliver(s, result(['a']), at('2026-06-01T10:03:00Z'), {}, hub)
      expect(await rowCount()).toBe(0)
      expect(await slotRow(s.key)).toEqual({ state: 'ended', failure: 'not_connected', result_text: "Shopify isn't connected" })
    }
    expect(await bell()).toBe(before)
  })

  it('any other hub error throws, so the end is retried and no wrong cause is recorded', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await expect(deliver(s, result(['a']), at('2026-06-01T10:03:00Z'), {}, { listTools: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'x' } }) })).rejects.toThrow('upstream_unavailable')
    expect((await slotRow(s.key))?.state).toBe('started')
  })
})

describe('a slot that already ended', () => {
  it('a re-delivery writes nothing more: not_connected first, then Shopify connected: no items, no bell, the slot unchanged', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z'), kind: 'manual' })
    await deliver(s, result(['a']), at('2026-06-01T10:03:00Z'), {}, hubWith([]))
    const notices = async () => (await db.prepare('SELECT COUNT(*) AS n FROM notices').first<number>('n'))!
    const before = { slot: await slotRow(s.key), notices: await notices() }
    expect(before.slot).toEqual({ state: 'ended', failure: 'not_connected', result_text: "Shopify isn't connected" })
    // The guard sits above the hub call: the second delivery never asks the hub (a hub that throws proves it).
    const tripwire = { listTools: async () => { throw new Error('the hub was asked for an ended slot') } }
    await deliver(s, result(['a']), at('2026-06-01T10:09:00Z'), {}, tripwire)
    expect(await rowCount()).toBe(0)
    expect(await notices()).toBe(before.notices)
    expect(await slotRow(s.key)).toEqual(before.slot)
  })
})

describe('the coverage backstop and incomplete runs', () => {
  it('counts only allowed store calls: a denied one leaves a complete result incomplete', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await db.prepare("UPDATE tool_calls SET decision = 'deny' WHERE turn_id = ?").bind(s.turnId).run()
    await deliver(s, result(['a']), at('2026-06-01T10:03:00Z'))
    expect((await slotRow(s.key))?.failure).toBe('incomplete')
  })

  it('a complete result from a turn with no store call saves as incomplete with all five gaps (items kept)', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await db.prepare('DELETE FROM tool_calls WHERE turn_id = ?').bind(s.turnId).run()
    await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, 'c', 'm_system', 'pre', 'mcp__inhouse__memory_search', 'allow', 1, 'x', 1)").bind(s.turnId).run()
    await deliver(s, result(['a']), at('2026-06-01T10:03:00Z'))
    expect(await slotRow(s.key)).toEqual({ state: 'ended', failure: 'incomplete', result_text: "found 1 thing; couldn't read orders, products, inventory, refunds, returns" })
    expect(await titles()).toContain('Title of a')
  })

  it('an incomplete result: items saved, the gap named, a card beside the items, and the admins told', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(['a'], { coverage: 'incomplete', gaps: ['refunds'] }), at('2026-06-01T10:03:00Z'))
    expect(await slotRow(s.key)).toEqual({ state: 'ended', failure: 'incomplete', result_text: "found 1 thing; couldn't read refunds" })
    expect(await titles()).toEqual(['Title of a', "The 6:00 AM check couldn't read everything: refunds"])
    const adminNotice = await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template = 'routine_failed' AND audience = 'admins' AND fields_json = ?").bind('{"code":"incomplete"}').first<number>('n')
    expect(adminNotice).toBeGreaterThanOrEqual(1)
  })

  it('10 items of 4 kinds (suffixed keys among them): one card per kind, the repeats dropped and counted, no cap reached', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const names = ['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd', 'a', 'b']
    await deliver(s, result([], { items: names.map((x, i) => item(x, { key: i < 4 ? keyOf(x) : `${keyOf(x)}-sku-${i}` })) }), at('2026-06-01T10:03:00Z'))
    expect(await titles()).toEqual(['Title of a', 'Title of b', 'Title of c', 'Title of d'])
    expect((await slotRow(s.key))?.result_text).toBe('found 4 things (fixed: 6 repeated, 6 rekeyed)')
  })

  it('dismissing an incomplete card leaves a later failed card of the same day visible', async () => {
    const first = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(first, result(['a'], { coverage: 'incomplete', gaps: ['refunds'] }), at('2026-06-01T10:03:00Z'))
    const store = todayStore({ db })
    const incompleteId = (await store.read(NOW)).items.find(i => i.id.startsWith('p_check_') && i.id.includes('_incomplete_'))!.id
    expect('ok' in (await store.setAside({ id: incompleteId, reason: 'dismissed', ifRev: 0 }, { actorId: MEMBER, requestId: 'r1', nowMs: NOW }))).toBe(true)
    expect(await titles()).toEqual(['Title of a'])
    const second = await addSlot({ claimed: at('2026-06-01T12:00:00Z'), kind: 'manual' })
    await deliver(second, null, at('2026-06-01T12:02:00Z'), { outcome: 'failed', failure: 'session_crashed' })
    const after = await titles()
    expect(after).toEqual(['Title of a', "The 8:02 AM check didn't finish"])
  })
})

describe('set aside', () => {
  const store = () => todayStore({ db })
  const w = (id: string, reason: 'snoozed' | 'dismissed' | 'done' | null, ifRev: number, nowMs = NOW) => store().setAside({ id, reason, ifRev }, { actorId: MEMBER, requestId: `req-${Math.random()}`, nowMs })
  const seed = async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(['a', 'b']), at('2026-06-01T10:03:00Z'))
    return (await db.prepare('SELECT id, key FROM today_items ORDER BY rowid').all<{ id: string; key: string }>()).results
  }

  it('a snooze at 23:50 comes back after local midnight; a dismissal stays through a second run that day; a new date shows the problem again', async () => {
    const [a, b] = await seed()
    // The weekday's 13:00 and 18:00 checks find the same two: the same ids, so one card each.
    for (const [time, iso] of [['13:00', '2026-06-01T17:00:00Z'], ['18:00', '2026-06-01T22:00:00Z']] as const) {
      await deliver(await addSlot({ claimed: at(iso), time }), result(['a', 'b']), at(iso) + 180_000)
    }
    expect(await rowCount()).toBe(2)
    const snoozedAt = at('2026-06-02T03:50:00Z') // 23:50 June 1 in New York
    expect('ok' in await w(a.id, 'snoozed', 0, snoozedAt)).toBe(true)
    expect('ok' in await w(b.id, 'dismissed', 0, snoozedAt)).toBe(true)
    // 23:55 June 1: both hidden.
    expect(await titles(at('2026-06-02T03:55:00Z'))).toEqual([])
    // A second run the same local day (a Run now): the same ids, still hidden.
    const manual = await addSlot({ claimed: at('2026-06-02T03:56:00Z'), kind: 'manual' })
    await deliver(manual, result(['a', 'b']), at('2026-06-02T03:57:00Z'))
    expect(await titles(at('2026-06-02T03:58:00Z'))).toEqual([])
    // Just after local midnight: the next local day has no run yet, so yesterday's list stands with the snoozed one back and the dismissed one still gone... and a card says today's check hasn't run once it is past 06:10.
    expect(await titles(at('2026-06-02T04:05:00Z'))).toEqual(['Title of a'])
    // Next morning's run: the same problem key on a new local date has a new id, so a dismissed problem comes back.
    const next = await addSlot({ claimed: at('2026-06-02T10:00:00Z'), localDate: '2026-06-02' })
    await deliver(next, result(['a', 'b']), at('2026-06-02T10:03:00Z'))
    expect(await titles(at('2026-06-02T12:00:00Z'))).toEqual(['Title of a', 'Title of b'])
  })

  it('an unknown id is not found; a first write over an existing row and a stale ifRev conflict with the current record; Undo keeps the row', async () => {
    const [a, b] = await seed()
    expect(await w('p_AAAAAAAAAAAAAAAAAAAAAA', 'dismissed', 0)).toEqual({ refused: 'not_found' })
    const first = await w(a.id, 'snoozed', 0)
    expect(first).toMatchObject({ ok: { reason: 'snoozed', rev: 1, by: MEMBER } })
    expect(await w(b.id, 'dismissed', 3)).toEqual({ refused: 'not_found' }) // a rev with no row to hold it
    const again = await w(a.id, 'dismissed', 0)
    expect(again).toMatchObject({ conflict: { reason: 'snoozed', rev: 1 } })
    const stale = await w(a.id, 'dismissed', 5)
    expect(stale).toMatchObject({ conflict: { rev: 1 } })
    expect(await w(a.id, 'dismissed', 1)).toMatchObject({ ok: { reason: 'dismissed', rev: 2 } })
    expect(await w(a.id, null, 2)).toMatchObject({ ok: { reason: null, rev: 3 } })
    expect(await titles()).toEqual(['Title of a', 'Title of b'])
    // The record stays (reason null) so the client's next write has its rev.
    expect((await store().read(NOW)).aside[a.id]).toMatchObject({ reason: null, rev: 3 })
    expect(await w(a.id, 'snoozed', 3)).toMatchObject({ ok: { rev: 4 } })
  })

  it('writes its audit line and its Activity line in the write\'s batch (a set-aside, not an Undo)', async () => {
    const [a] = await seed()
    const before = await lastLineId(db)
    const activityBefore = (await db.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM activity_lines').first<number>('n'))!
    await w(a.id, 'dismissed', 0)
    await w(a.id, null, 1)
    const lines = await linesSince(db, before)
    expect(lines.map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['today.set_aside', MEMBER, { itemId: a.id, reason: 'dismissed' }],
      ['today.set_aside', MEMBER, { itemId: a.id, reason: null }],
    ])
    const activity = (await db.prepare("SELECT template, actor_id, source_key FROM activity_lines WHERE source = 'today-aside' AND n > ?").bind(activityBefore).all<{ template: string; actor_id: string; source_key: string }>()).results
    expect(activity).toEqual([{ template: 'today_set_aside', actor_id: MEMBER, source_key: `${a.id}|1` }])
  })

  it('a done hides its card for good, past the next local midnight, with its own Activity line; Undo brings it back', async () => {
    const [a] = await seed()
    const activityBefore = (await db.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM activity_lines').first<number>('n'))!
    const before = await lastLineId(db)
    expect(await w(a.id, 'done', 0)).toMatchObject({ ok: { reason: 'done', rev: 1, by: MEMBER } })
    expect(await titles()).toEqual(['Title of b'])
    // 00:30 June 2 in New York, before the next check: yesterday's list stands, and the done card stays gone.
    expect(await titles(at('2026-06-02T04:30:00Z'))).toEqual(['Title of b'])
    expect((await linesSince(db, before)).map(l => JSON.parse(l.args_json))).toEqual([{ itemId: a.id, reason: 'done' }])
    const activity = (await db.prepare("SELECT template, source_key FROM activity_lines WHERE source = 'today-aside' AND n > ?").bind(activityBefore).all<{ template: string; source_key: string }>()).results
    expect(activity).toEqual([{ template: 'today_done', source_key: `${a.id}|1` }])
    expect(await w(a.id, null, 1)).toMatchObject({ ok: { reason: null, rev: 2 } })
    expect(await titles()).toEqual(['Title of a', 'Title of b'])
  })

  it("the handled list holds the shown run's items set aside on the local today, with their records; an Undo leaves it", async () => {
    const [a, b] = await seed()
    expect((await store().read(NOW)).handled).toEqual([])
    await w(a.id, 'done', 0)
    await w(b.id, 'snoozed', 0, NOW + 60_000)
    const r = await store().read(NOW + 120_000)
    expect(r.items.map(p => p.id).filter(id => id === a.id || id === b.id)).toEqual([])
    expect(r.handled.map(h => [h.item.title, h.aside.reason, h.aside.rev, h.aside.by])).toEqual([['Title of a', 'done', 1, MEMBER], ['Title of b', 'snoozed', 1, MEMBER]])
    expect(r.handled[0]!.aside).toEqual(r.aside[a.id])
    await w(b.id, null, 1, NOW + 180_000)
    expect((await store().read(NOW + 240_000)).handled.map(h => h.item.title)).toEqual(['Title of a'])
    // After local midnight the done card is still hidden, but it was set aside yesterday: no longer today's handled.
    expect((await store().read(at('2026-06-02T04:30:00Z'))).handled).toEqual([])
  })

  it('a conflicting write writes no audit line and no Activity line', async () => {
    const [a] = await seed()
    await w(a.id, 'snoozed', 0)
    const before = await lastLineId(db)
    const linesBefore = (await db.prepare("SELECT COUNT(*) AS n FROM activity_lines WHERE source = 'today-aside'").first<number>('n'))!
    await w(a.id, 'dismissed', 0)
    expect(await linesSince(db, before)).toEqual([])
    expect((await db.prepare("SELECT COUNT(*) AS n FROM activity_lines WHERE source = 'today-aside'").first<number>('n'))!).toBe(linesBefore)
  })
})

describe("the scenes' data on route 57", () => {
  const store = () => todayStore({ db })
  const titlesOf = (ps: { title: string }[]) => ps.map(p => p.title)

  it("beside today's failed check, yesterday's open cards are previous and only the status card is listed; one set aside leaves previous", async () => {
    const y = await addSlot({ claimed: at('2026-05-31T10:00:00Z'), localDate: '2026-05-31' })
    await deliver(y, result(['a', 'b']), at('2026-05-31T10:03:00Z'))
    const t = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(t, null, at('2026-06-01T10:02:00Z'), { outcome: 'failed', failure: 'session_crashed' })
    const r = await store().read(NOW)
    expect(titlesOf(r.items)).toEqual(["The 6:00 AM check didn't finish"])
    expect(titlesOf(r.previous)).toEqual(['Title of a', 'Title of b'])
    const a = r.previous[0]!
    expect('ok' in await store().setAside({ id: a.id, reason: 'done', ifRev: 0 }, { actorId: MEMBER, requestId: 'r-prev', nowMs: NOW })).toBe(true)
    const after = await store().read(NOW + 60_000)
    expect(titlesOf(after.previous)).toEqual(['Title of b'])
    expect(titlesOf(after.handled.map(h => h.item))).toEqual(['Title of a'])
  })

  it("beside today's not-connected store or a check switched off, yesterday's open cards are neither today's nor previous", async () => {
    const y = await addSlot({ claimed: at('2026-05-31T10:00:00Z'), localDate: '2026-05-31' })
    await deliver(y, result(['a', 'b']), at('2026-05-31T10:03:00Z'))
    const n = await addSlot({ state: 'ended', failure: 'not_connected', text: "Shopify isn't connected", claimed: at('2026-06-01T10:00:00Z'), ended: at('2026-06-01T10:00:30Z') })
    const notConnected = await store().read(NOW)
    expect(notConnected.items[0]?.next).toBe('Ask Name to check the Shopify connection')
    expect([titlesOf(notConnected.items), notConnected.previous]).toEqual([["Shopify isn't connected yet"], []])
    await db.prepare('DELETE FROM routine_slots WHERE slot_key = ?').bind(n.key).run()
    // No slot today and the check off past its 6:00 time: the "is off" card alone.
    await db.prepare('UPDATE routines SET enabled = 0 WHERE id = ?').bind(ROUTINE).run()
    const off = await store().read(NOW)
    expect([off.items.length, off.items[0]!.id.includes('_off_'), off.previous]).toEqual([1, true, []])
  })

  it("a day whose check ran keeps its cards as today's: previous is empty", async () => {
    await deliver(await addSlot({ claimed: at('2026-06-01T10:00:00Z') }), result(['a']), at('2026-06-01T10:03:00Z'))
    const r = await store().read(NOW)
    expect(titlesOf(r.items)).toEqual(['Title of a'])
    expect(r.previous).toEqual([])
  })

  it("the running check's progress comes from its turn's allowed Shopify reads; none once it ended", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T14:58:00Z'), kind: 'manual' })
    const read = (n: number, tool: string) => db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, 'c', 'm_system', 'PreToolUse', ?, 'allow', 1, 'x', 1)").bind(s.turnId, n, tool)
    await db.batch([read(1, 'mcp__apps__orders_search'), read(2, 'mcp__apps__products_search'), read(3, 'mcp__apps__code_describe')])
    const r = await store().read(NOW)
    expect(r.progress).toEqual({
      startedAt: { iso: '2026-06-01T14:58:00.000Z', ms: at('2026-06-01T14:58:00Z') }, found: null, offTools: [],
      sources: [
        { tool: 'shopify', label: 'Orders', reads: null, state: 'done' }, { tool: 'shopify', label: 'Stock', reads: null, state: 'reading' },
        { tool: 'shopify', label: 'Returns', reads: null, state: 'waiting' }, { tool: 'shopify', label: 'Refunds', reads: null, state: 'waiting' },
      ],
    })
    await deliver(s, result(['a']), at('2026-06-01T15:00:30Z'))
    expect((await store().read(NOW + 60_000)).progress).toBeNull()
  })

  it("an incomplete run: the receipt marks its find, the unread kinds and the rest clear; a partial read names no skipped tool", async () => {
    await deliver(await addSlot({ claimed: at('2026-06-01T10:00:00Z') }), result(['a'], { coverage: 'incomplete', gaps: ['refunds'] }), at('2026-06-01T10:03:00Z'))
    const r = await store().read(NOW)
    // Shopify was read (its find shows): the status card names the area it missed instead.
    expect(r.skippedTool).toBeNull()
    expect(r.items.map(p => p.title)).toContain("The 6:00 AM check couldn't read everything: refunds")
    expect(r.receipt?.map(row => `${row.key}:${row.state}`)).toEqual([
      'late-orders:found', 'unpaid-orders:clear', 'open-returns:clear', 'returns-not-restocked:clear', 'refund-spike:notRead', 'low-stock:clear', 'out-of-stock:clear', 'oversold:clear',
    ])
  })

  it('nothing shown: no receipt, nothing skipped, no progress, nothing handled or previous', async () => {
    const r = await store().read(NOW)
    expect([r.receipt, r.skippedTool, r.progress, r.handled, r.previous, r.picks]).toEqual([null, null, null, [], [], null])
  })
})

describe('the routes (rows 57 and 58), every role', () => {
  const person = (memberId: string, role: 'member' | 'admin'): Principal => ({ kind: 'person', memberId, role, subject: `s-${memberId}`, requestId: `req-${Math.random()}`, expMs: Date.now() + 600_000 })
  const monitor = (): Principal => ({ kind: 'service', name: 'monitor', requestId: `req-${Math.random()}` })
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
  async function send(principal: Principal, method: 'GET' | 'PUT', path: string, body?: unknown) {
    const parts: ApiParts = { authenticate: async () => ({ principal }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }
    const res = await api(parts, new Request(`http://brand.localhost:8787${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body), headers: body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'http://brand.localhost:8787' },
    }), env, ctx, 'req-test')
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const seedOne = async () => {
    const claimed = Date.now() - 1000
    const s = await addSlot({ claimed, kind: 'manual', localDate: intlZone('America/New_York')(claimed).date })
    await deliver(s, result(['a']), Date.now())
    return (await db.prepare('SELECT id FROM today_items').first<string>('id'))!
  }

  it('members and Admins read Today; a service token is refused', async () => {
    for (const p of [person(MEMBER, 'member'), person(ADMIN, 'admin')]) {
      const r = await send(p, 'GET', '/api/today')
      expect(r.status).toBe(200)
      expect(Object.keys(r.body).sort()).toEqual(['aside', 'can', 'check', 'durationMs', 'escalatedIds', 'fixed', 'fixes', 'handled', 'items', 'leftOut', 'newAt', 'offTools', 'picks', 'previous', 'progress', 'receipt', 'skippedTool', 'skippedTools', 'stoppedMeta', 'summary'])
    }
    expect(await send(monitor(), 'GET', '/api/today')).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
  })

  it("a newer build's stored kind, area, severity, figures' tool and picks still answer route 57 (a rollback): each degrades, none fails Today", async () => {
    const id = await seedOne()
    const stored = JSON.parse((await db.prepare('SELECT item_json FROM today_items WHERE id = ?').bind(id).first<string>('item_json'))!) as Record<string, unknown>
    const later = { ...stored, key: 'ad-spend-spike', area: 'Ads', sev: '#1f6feb', channel: 'meta', sources: [{ n: '#1', text: 'Campaign 4', url: 'x' }] }
    await db.prepare('UPDATE today_items SET item_json = ? WHERE id = ?').bind(JSON.stringify(later), id).run()
    const pick = (cardId: string, over: Record<string, unknown> = {}) => ({ id: cardId, kind: 'topic', tool: null, tag: 'Stock', question: 'Q?', fact: 'F.', minutes: 1, icon: 'box', schedule: null, ...over })
    const picks = { sets: [[pick('topic:stock', { icon: 'rocket' }), pick('agent:ads', { kind: 'agent', tool: 'meta-ads' })], [pick('agent:only', { kind: 'agent' })]], fromRun: 'run', dealtAt: 1 }
    expect((await db.prepare('UPDATE today_picks SET picks_json = ? WHERE slot_key = (SELECT slot_key FROM today_items WHERE id = ?)').bind(JSON.stringify(picks), id).run()).meta.changes).toBe(1)
    const asOf = Date.now() - 60_000
    await db.prepare('DELETE FROM today_summaries').run()
    await db.prepare('INSERT INTO today_summaries (local_date, as_of_ms, summary_json) VALUES (?, ?, ?)')
      .bind(DAY, asOf, JSON.stringify({ tool: 'stripe', asOf: { iso: new Date(asOf).toISOString(), ms: asOf }, sales: null, waiting: null, refunds: null })).run()
    const r = await send(person(MEMBER, 'member'), 'GET', '/api/today')
    await db.prepare('DELETE FROM today_summaries').run()
    expect(r.status).toBe(200)
    const [card] = r.body.items as Record<string, unknown>[]
    // No kind's rule or question for a kind this build doesn't know; the area and severity as stored; the extra keys dropped.
    expect(card).toMatchObject({ id, area: 'Ads', sev: '#1f6feb', band: 'today', due: expect.stringMatching(/^Started /) })
    expect(card).not.toHaveProperty('rule')
    expect(card).not.toHaveProperty('question')
    expect(card).not.toHaveProperty('channel')
    expect((r.body.receipt as { key: string; state: string }[]).every(row => row.state !== 'found')).toBe(true)
    expect(r.body.summary).toBeNull()
    expect(r.body.picks).toEqual({ sets: [[pick('topic:stock', { icon: null })]], fromRun: 'run' })
  })

  it('another member reads the asked flag without a task link, and Undo clears it', async () => {
    const id = await seedOne()
    const path = `/api/today/${id}/aside`
    const admin = person(ADMIN, 'admin')
    const member = person(MEMBER, 'member')
    const ask = { reason: 'done', asked: true, ifRev: 0 }
    expect((await send(admin, 'PUT', path, { ...ask, chatId: 'private' })).status).toBe(400)
    expect((await send(admin, 'PUT', path, { ...ask, reason: 'snoozed' })).status).toBe(400)
    const saved = await send(admin, 'PUT', path, ask)
    expect(saved.body).toMatchObject({ reason: 'done', asked: true, by: ADMIN, rev: 1 })
    const read = await send(member, 'GET', '/api/today')
    expect(read.body.aside).toEqual({ [id]: saved.body })
    expect(read.body.handled).toMatchObject([{ item: { id }, aside: saved.body }])
    expect(saved.body).not.toHaveProperty('chatId')
    const undo = await send(member, 'PUT', path, { reason: null, ifRev: 1 })
    expect(undo.body).toMatchObject({ reason: null, rev: 2 })
    expect(undo.body).not.toHaveProperty('asked')
    expect((await send(member, 'PUT', path, { reason: 'done', ifRev: 2 })).body).toMatchObject({ asked: false })
  })

  it('a Member and an Admin set an item aside; a service token is refused with no line', async () => {
    const id = await seedOne()
    expect((await send(person(MEMBER, 'member'), 'PUT', `/api/today/${id}/aside`, { reason: 'snoozed', ifRev: 0 })).status).toBe(200)
    const before = await lastLineId(db)
    expect((await send(monitor(), 'PUT', `/api/today/${id}/aside`, { reason: 'dismissed', ifRev: 1 })).status).toBe(403)
    expect(await linesSince(db, before)).toEqual([])
    const done = await send(person(ADMIN, 'admin'), 'PUT', `/api/today/${id}/aside`, { reason: null, ifRev: 1 })
    expect(done.status).toBe(200)
    expect(done.body).toMatchObject({ reason: null, rev: 2, by: ADMIN })
    expect((await linesSince(db, before)).map(l => [l.action, JSON.parse(l.args_json)])).toEqual([['today.set_aside', { itemId: id, reason: null }]])
  })

  it('refuses a bad id (404), a bad body or `declined` (400), a stale ifRev (409 with the current record) and an unknown id (404)', async () => {
    const id = await seedOne()
    const p = person(MEMBER, 'member')
    expect((await send(p, 'PUT', '/api/today/not-an-id/aside', { reason: 'snoozed', ifRev: 0 })).status).toBe(404)
    for (const body of [{}, { reason: 'declined', ifRev: 0 }, { reason: 'snoozed' }, { reason: 'snoozed', ifRev: -1 }, { reason: 'snoozed', ifRev: 0, extra: 1 }, { reason: 'snoozed', ifRev: 1.5 }]) {
      expect((await send(p, 'PUT', `/api/today/${id}/aside`, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await send(p, 'PUT', '/api/today/p_AAAAAAAAAAAAAAAAAAAAAA/aside', { reason: 'snoozed', ifRev: 0 })).status).toBe(404)
    await send(p, 'PUT', `/api/today/${id}/aside`, { reason: 'snoozed', ifRev: 0 })
    const stale = await send(p, 'PUT', `/api/today/${id}/aside`, { reason: 'dismissed', ifRev: 0 })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: { code: 'conflict', current: { reason: 'snoozed', rev: 1 } } })
    expect((await send(p, 'GET', '/api/today?x=1')).status).toBe(400)
  })

  it('an item\'s trace goes only where route 33 shows it: the morning check\'s to an Admin, a person\'s run\'s to its creator (failure 7)', async () => {
    const claimed = Date.now() - 1000
    const s = await addSlot({ claimed, kind: 'manual', localDate: intlZone('America/New_York')(claimed).date })
    await deliver(s, result(['a']), Date.now())
    const traceFor = async (p: Principal) => {
      const r = await send(p, 'GET', '/api/today')
      expect(r.status).toBe(200)
      const [it] = r.body.items as { trace?: string }[]
      return it.trace ?? null
    }
    // The run's chat isn't the routine principal's (none here): no viewer is given the trace.
    expect([await traceFor(person(MEMBER, 'member')), await traceFor(person(ADMIN, 'admin'))]).toEqual([null, null])
    const chatId = (await db.prepare('SELECT chat_id FROM routine_slots WHERE slot_key = ?').bind(s.key).first<string>('chat_id'))!
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'Morning check', 0, 0)").bind(chatId).run()
    expect([await traceFor(person(MEMBER, 'member')), await traceFor(person(ADMIN, 'admin')), await traceFor(person('m_today_admin2', 'admin'))])
      .toEqual([null, s.runId, s.runId])
    await db.prepare('UPDATE routine_slots SET creator_id = ? WHERE slot_key = ?').bind(MEMBER, s.key).run()
    expect([await traceFor(person(MEMBER, 'member')), await traceFor(person(ADMIN, 'admin'))]).toEqual([s.runId, null])
    await db.prepare('DELETE FROM chats WHERE id = ?').bind(chatId).run()
  })

  it("a handled item's trace goes through the same check as a card's: the morning check's to an Admin, never a Member", async () => {
    const claimed = Date.now() - 1000
    const s = await addSlot({ claimed, kind: 'manual', localDate: intlZone('America/New_York')(claimed).date })
    await deliver(s, result(['a']), Date.now())
    const chatId = (await db.prepare('SELECT chat_id FROM routine_slots WHERE slot_key = ?').bind(s.key).first<string>('chat_id'))!
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'Morning check', 0, 0)").bind(chatId).run()
    const admin = person(ADMIN, 'admin')
    const [card] = (await send(admin, 'GET', '/api/today')).body.items as { id: string }[]
    expect((await send(admin, 'PUT', `/api/today/${card!.id}/aside`, { reason: 'done', ifRev: 0 })).status).toBe(200)
    const handledTrace = async (p: Principal) => {
      const r = await send(p, 'GET', '/api/today')
      expect(r.status).toBe(200)
      expect(r.body.items).toEqual([])
      const [h] = r.body.handled as { item: { id: string; trace?: string } }[]
      expect(h!.item.id).toBe(card!.id)
      return h!.item.trace ?? null
    }
    expect([await handledTrace(person(MEMBER, 'member')), await handledTrace(admin)]).toEqual([null, s.runId])
    await db.prepare('DELETE FROM chats WHERE id = ?').bind(chatId).run()
  })

  it("a previous card's trace goes through the same check as a card's: the morning check's to an Admin, never a Member", async () => {
    const claimed = Date.now() - 1000
    const today = intlZone('America/New_York')(claimed).date
    // Yesterday by the calendar (prevDate), not 24 hours back: a 23- or 25-hour local day would land on the wrong date.
    const yesterday = claimed - 86_400_000
    const y = await addSlot({ claimed: yesterday, kind: 'manual', localDate: prevDate(today) })
    await deliver(y, result(['a']), yesterday + 1000)
    const t = await addSlot({ claimed, localDate: today })
    await deliver(t, null, Date.now(), { outcome: 'failed', failure: 'session_crashed' })
    const chatId = (await db.prepare('SELECT chat_id FROM routine_slots WHERE slot_key = ?').bind(y.key).first<string>('chat_id'))!
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'Morning check', 0, 0)").bind(chatId).run()
    const previousTrace = async (p: Principal) => {
      const r = await send(p, 'GET', '/api/today')
      expect(r.status).toBe(200)
      const [prev] = r.body.previous as { title: string; trace?: string }[]
      expect(prev!.title).toBe('Title of a')
      return prev!.trace ?? null
    }
    expect([await previousTrace(person(MEMBER, 'member')), await previousTrace(person(ADMIN, 'admin'))]).toEqual([null, y.runId])
    await db.prepare('DELETE FROM chats WHERE id = ?').bind(chatId).run()
  })

  it('the answer lists the records of every card, set aside or not, and leaves the set aside ones out of items', async () => {
    const id = await seedOne()
    const p = person(MEMBER, 'member')
    await send(p, 'PUT', `/api/today/${id}/aside`, { reason: 'dismissed', ifRev: 0 })
    const r = await send(p, 'GET', '/api/today')
    expect((r.body.items as unknown[])).toEqual([])
    expect(r.body.aside).toMatchObject({ [id]: { reason: 'dismissed', rev: 1, by: MEMBER } })
  })
})

describe('Today build 2, PR 3: the figures after the check, and the summary on route 57', () => {
  beforeEach(async () => {
    scheduler.scheduled.length = 0
    await db.prepare('DELETE FROM today_summaries').run()
  })
  const figuresTasks = () => scheduler.scheduled.filter(t => t.kind === 'today-figures')
  const summaryOf = (asOfMs: number) => ({
    tool: 'shopify', asOf: { iso: new Date(asOfMs).toISOString(), ms: asOfMs },
    sales: { total: { minor: 123_45, currency: 'USD' }, previous: null }, waiting: { count: 2, oldestPaidAt: null }, refunds: null,
  })
  const store = (localDate: string, asOfMs: number, json: unknown = summaryOf(asOfMs)) =>
    db.prepare('INSERT OR REPLACE INTO today_summaries (local_date, as_of_ms, summary_json) VALUES (?, ?, ?)').bind(localDate, asOfMs, JSON.stringify(json)).run()

  it('every end of the check schedules the figures task due now, whatever the outcome; not_connected schedules none', async () => {
    const ends: [Record<string, unknown> | null, Partial<TurnEndPayload>][] = [[result(['a']), {}], [null, { outcome: 'failed', failure: 'session_crashed' }], [{ ...result(['a']), coverage: 'incomplete', gaps: ['refunds'] }, {}]]
    for (const [i, [structured, e]] of ends.entries()) {
      const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') + i, kind: 'manual' })
      const endMs = at('2026-06-01T10:03:00Z') + i
      await deliver(s, structured, endMs, e)
      // A run that stored picks asks for them dealt again once the day's figures are in; the failed turn (i = 1) stored none.
      expect(figuresTasks().at(-1)).toEqual({ id: 'today-figures', kind: 'today-figures', dueAtMs: endMs, payload: { slotKey: s.key, ...(i === 1 ? {} : { repick: expect.objectContaining({ localDate: DAY, runId: s.runId, leads: [] }) }) } })
    }
    expect(figuresTasks()).toHaveLength(ends.length)
    const off = await addSlot({ claimed: at('2026-06-01T11:00:00Z'), kind: 'manual' })
    await deliver(off, result(['a']), at('2026-06-01T11:03:00Z'), {}, hubWith([]))
    expect(figuresTasks()).toHaveLength(ends.length)
    // A failed turn's own failure takes the slot's, but the store still isn't connected: no figures task.
    const crashedOff = await addSlot({ claimed: at('2026-06-01T12:00:00Z'), kind: 'manual' })
    await deliver(crashedOff, null, at('2026-06-01T12:03:00Z'), { outcome: 'failed', failure: 'session_crashed' }, hubWith([]))
    expect(figuresTasks()).toHaveLength(ends.length)
  })

  it('no Shopify: the check clears the summary and the stored days, so Today shows none and another shop reads its own', async () => {
    await store(DAY, NOW - 60_000)
    await db.prepare("INSERT INTO today_figure_days (local_date, tz, currency, sales_minor, sales_orders, read_at_ms) VALUES ('2026-05-30', 'America/New_York', 'USD', 1000, 1, 0)").run()
    expect((await todayStore({ db }).read(NOW)).summary).not.toBeNull()
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z'), kind: 'manual' })
    await deliver(s, result(['a']), at('2026-06-01T10:03:00Z'), {}, hubWith([]))
    expect((await todayStore({ db }).read(NOW)).summary).toBeNull()
    expect((await db.prepare('SELECT COUNT(*) AS n FROM today_figure_days').first<{ n: number }>())?.n).toBe(0)
  })

  it('serves the newest summary up to 7 days after it was read, then null; a stored summary that does not parse throws', async () => {
    expect((await todayStore({ db }).read(NOW)).summary).toBeNull()
    await store('2026-05-30', NOW - 3 * 86_400_000)
    await store('2026-05-31', NOW - 2 * 86_400_000)
    expect((await todayStore({ db }).read(NOW)).summary).toEqual(summaryOf(NOW - 2 * 86_400_000))
    expect((await todayStore({ db }).read(NOW - 2 * 86_400_000 + 7 * 86_400_000)).summary).toEqual(summaryOf(NOW - 2 * 86_400_000))
    expect((await todayStore({ db }).read(NOW - 2 * 86_400_000 + 7 * 86_400_000 + 1)).summary).toBeNull()
    await store(DAY, NOW - 1000, { ...summaryOf(NOW - 1000), sales: { total: { minor: 1.5, currency: 'USD' }, previous: null } })
    await expect(todayStore({ db }).read(NOW)).rejects.toThrow()
  })
})

// More tools than the store, end to end. Ways it can fail, written first:
//  1. another tool's card stands though the turn never called that tool, or is dropped though it did;
//  2. a Shopify-only run's summary or receipt changes; a run that read Stripe doesn't list Stripe's kinds;
//  3. a card found amber then red the same day isn't marked escalated, or one red from the start, or back to amber, is;
//  4. an incomplete run that names only another tool's gap moves the store's earlier cards, or leaves that tool's behind.
describe('more tools than the store', () => {
  // Earlier tests leave stored figures and picks behind; these read Today whole.
  beforeEach(async () => { await db.batch([db.prepare('DELETE FROM today_summaries'), db.prepare('DELETE FROM today_picks')]) })
  const STRIPE_TOOL: ToolInfo = { name: 'payments_list_disputes', connector: 'mcp:payments', description: 'x', inputSchema: {} }
  const STRIPE_CONNECTION = {
    accountId: 'mcp:payments', slug: 'payments', generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false,
    state: 'live', list: null, tools: [{ name: 'list_disputes', hubName: 'payments_list_disputes', defHash: 'a'.repeat(64), mode: 'read', hidden: null }], owner: null,
    destinations: { mcp: 'https://mcp.stripe.com/' },
  }
  const deliverWith = (s: { key: string; turnId: string; runId: string }, structured: unknown, nowMs: number, connection: object = STRIPE_CONNECTION) => {
    const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: structured }
    const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
    const env_ = { DB: db, HUB: hubWith([tool('shopify'), STRIPE_TOOL]), HUB_CONNECT: { listConnections: async () => ({ ok: true, value: [connection] }), listAccounts: async () => ({ ok: true, value: [] }) } }
    return routineEnd(task, { nowMs, env: env_ as unknown as Env, scheduler, agent: { changed: () => {} } })
  }
  const stripeCall = (turnId: string) => db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 1, 'c', 'm_system', 'pre', 'mcp__apps__payments_list_disputes', 'allow', 1, 'x', 1)").bind(turnId).run()
  const dispute = (sev: string) => item('dispute-deadline', { sev, area: 'Money' })

  it("drops a Stripe card from a turn that never called Stripe (counted), and the summary and receipt stay the store's", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliverWith(s, result(['a'], { items: [item('a'), dispute('#b97a14')] }), at('2026-06-01T10:03:00Z'), { ...STRIPE_CONNECTION, paused: true }) // a readable one makes it incomplete (multi-tool.test.ts)
    expect(await titles()).toEqual(['Title of a'])
    expect((await slotRow(s.key))?.result_text).toBe('found 1 thing (fixed: 1 unread)')
    const today = await todayStore({ db }).read(NOW)
    expect(today.receipt!.map(r => r.key)).toEqual(Object.keys(PROBLEM_KINDS).slice(0, 8))
  })

  it("keeps it when the turn called Stripe: the summary names the tools checked and the receipt lists Stripe's kinds", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await stripeCall(s.turnId)
    await deliverWith(s, result([], { items: [dispute('#b97a14')] }), at('2026-06-01T10:03:00Z'))
    expect(await titles()).toEqual(['Title of dispute-deadline'])
    expect((await slotRow(s.key))?.result_text).toBe('found 1 thing; checked Shopify, Stripe')
    const today = await todayStore({ db }).read(NOW)
    expect(today.receipt!.filter(r => r.state === 'found').map(r => r.key)).toEqual(['dispute-deadline'])
    expect(today.receipt!.map(r => r.key).slice(8)).toEqual(['dispute-deadline', 'payout-failed', 'payment-decline-spike', 'fraud-warning'])
    expect(today.items[0]).toMatchObject({ logos: ['stripe'], fix: 'Send the evidence in Stripe before the deadline.' })
    expect(today.durationMs).toBe(180_000)
  })

  it('marks a card escalated when a later run of the day finds it red after amber, and keeps the mark while it stays red', async () => {
    const first = await addSlot({ claimed: at('2026-06-01T10:00:00Z'), kind: 'manual' })
    await stripeCall(first.turnId)
    await deliverWith(first, result([], { items: [dispute('#b97a14'), item('c')] }), at('2026-06-01T10:03:00Z'))
    expect((await todayStore({ db }).read(NOW)).escalatedIds).toEqual([])
    const second = await addSlot({ claimed: at('2026-06-01T12:00:00Z'), kind: 'manual' })
    await stripeCall(second.turnId)
    await deliverWith(second, result([], { items: [dispute('#b23c22'), item('c')] }), at('2026-06-01T12:03:00Z'))
    const read = await todayStore({ db }).read(NOW)
    const disputeId = read.items.find(p => p.title === 'Title of dispute-deadline')!.id
    expect(read.escalatedIds).toEqual([disputeId])
    const third = await addSlot({ claimed: at('2026-06-01T13:00:00Z'), kind: 'manual' })
    await stripeCall(third.turnId)
    await deliverWith(third, result([], { items: [dispute('#b23c22')] }), at('2026-06-01T13:03:00Z'))
    expect((await todayStore({ db }).read(NOW)).escalatedIds).toEqual([disputeId])
    const fourth = await addSlot({ claimed: at('2026-06-01T14:00:00Z'), kind: 'manual' })
    await stripeCall(fourth.turnId)
    await deliverWith(fourth, result([], { items: [dispute('#b97a14')] }), at('2026-06-01T14:03:00Z'))
    expect((await todayStore({ db }).read(NOW)).escalatedIds).toEqual([])
  })

  it('a card dismissed while amber comes back when a later run finds it red; dismissed again, it stays away though it is found red once more', async () => {
    const run = async (hour: string, sev: string) => {
      const s = await addSlot({ claimed: at(`2026-06-01T${hour}:00:00Z`), kind: 'manual' })
      await stripeCall(s.turnId)
      await deliverWith(s, result([], { items: [dispute(sev), item('c')] }), at(`2026-06-01T${hour}:03:00Z`))
    }
    const today = async (hour: string) => { const r = await todayStore({ db }).read(at(`2026-06-01T${hour}:30:00Z`)); return { listed: r.items.map(p => p.title), handled: r.handled.map(h => h.item.title), aside: r.aside } }
    const dismiss = (id: string, hour: string, ifRev: number) => todayStore({ db }).setAside({ id, reason: 'dismissed', ifRev }, { actorId: MEMBER, nowMs: at(`2026-06-01T${hour}:20:00Z`), requestId: `req_${hour}` })
    const TITLE = 'Title of dispute-deadline'
    await run('10', '#b97a14')
    const id = (await todayStore({ db }).read(at('2026-06-01T10:10:00Z'))).items.find(p => p.title === TITLE)!.id
    expect(await dismiss(id, '10', 0)).toHaveProperty('ok')
    expect(await today('10')).toMatchObject({ listed: ['Title of c'], handled: [TITLE] })
    await run('11', '#b97a14')
    expect(await today('11')).toMatchObject({ listed: ['Title of c'], handled: [TITLE] })
    await run('12', '#b23c22')
    const back = await today('12')
    expect(back.listed).toContain(TITLE)
    expect(back.handled).toEqual([])
    expect(await dismiss(id, '12', back.aside[id]!.rev)).toHaveProperty('ok')
    await run('13', '#b23c22')
    expect(await today('13')).toMatchObject({ listed: ['Title of c'], handled: [TITLE] })
  })

  it("a later run that couldn't read Stripe keeps Stripe's earlier card, moves none of the store's and names Stripe as skipped", async () => {
    const first = await addSlot({ claimed: at('2026-06-01T10:00:00Z'), kind: 'manual' })
    await stripeCall(first.turnId)
    await deliverWith(first, result(['a'], { items: [item('a'), dispute('#b97a14')] }), at('2026-06-01T10:03:00Z'))
    const second = await addSlot({ claimed: at('2026-06-01T12:00:00Z'), kind: 'manual' })
    await deliverWith(second, result([], { coverage: 'incomplete', gaps: ['stripe:disputes', 'stripe:payouts', 'stripe:charges', 'stripe:fraud'] }), at('2026-06-01T12:03:00Z'))
    const words = 'Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud'
    expect((await slotRow(second.key))?.result_text).toBe(`found 0 things; couldn't read ${words}; checked Shopify, Stripe`)
    const read = await todayStore({ db }).read(NOW)
    expect(read.items.map(p => p.title)).toEqual(['Title of dispute-deadline', `The 8:03 AM check couldn't read everything: ${words}`])
    expect(read.skippedTools?.map(t => t.tool)).toEqual(['stripe'])
    expect(read.skippedTool).toBe('stripe')
  })
})
