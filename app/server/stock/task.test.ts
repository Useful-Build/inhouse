// The `stock-reads` task over the migrated test D1. The hub is a fake store answering the two stock tools' pages (their own
// tests pin those against Shopify's answers), refusing any argument they don't take. Ways it can fail:
//  1. the stored days aren't the store's: an order on the wrong day, split or counted twice across pages, runs or a long
//     order, or a day stored before it was read whole (property, against the store's own list, with reads that fail);
//  2. a day already stored is read again, or one of another zone is used;
//  3. a rate limit or a big store doesn't re-arm, re-arms past 3 runs, or loses its place;
//  4. a variant's stock is stale, never read, or read at only some of its locations;
//  5. a store that can't be read writes anything, or our own mistake (a tool or argument refused, a broken payload) is quiet.
import { fc, it as prop } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, HubError, HubResult } from '../../hub/index/contract.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { plusDays } from '../../shared/reorder.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { MAX_RUNS, REARM_MS, STOCK_TASK, stockReads } from './task.ts'
import { openOrders } from './on-order.ts'
import { stockRead } from './plan.ts'
import { variant } from './testing/support.ts'

const db = env.DB
const TZ = 'America/New_York'
/** 7:30 AM in New York on Nov 16, 2026: two weeks back crosses the clock change of Nov 1. */
const NOW = Date.parse('2026-11-16T12:30:00Z')
const TODAY = '2026-11-16'
const FROM = '2026-11-02'

/** An order on a local date: units by variant number. One with more than 10 lines is left to be read alone. */
interface Order { day: string; lines: { v: number; n: number }[] }
interface Hub { page?: number; fail?: (name: string, n: number) => HubError | null; manyLocations?: number[]; /** How few variants a read must ask for to hold all the locations of one at many. */ fitting?: number; gone?: number[]; soldOut?: number[]; oversell?: number[]; madeMs?: Record<number, number>; olderHub?: boolean }
function fakeStore(orders: readonly Order[], o: Hub = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const sorted = [...orders].sort((a, b) => a.day.localeCompare(b.day))
  const sum = (lines: Order['lines']) => { const m = new Map<string, number>(); for (const l of lines) m.set(String(l.v), (m.get(String(l.v)) ?? 0) + l.n); return [...m].map(([v, n]) => ({ variant: v, n })) }
  const callTool = async (_: CallerScope, name: string, args: Record<string, unknown>): Promise<HubResult<{ data: unknown }>> => {
    const refused = o.fail?.(name, calls.length) ?? null
    calls.push({ name, args: structuredClone(args) })
    if (refused !== null) return { ok: false, error: refused }
    const known = name === 'stock_sales_page' ? ['tz', 'from', 'to', 'order', 'after'] : ['ids']
    const extra = Object.keys(args).find(k => !known.includes(k))
    if (extra !== undefined) return { ok: false, error: { code: 'invalid_args', message: extra } }
    if (name === 'stock_levels_page') {
      const ids = args.ids as string[]
      const number = (id: string) => Number(id.slice(id.lastIndexOf('/') + 1))
      return { ok: true, value: { data: {
        currency: 'USD', gone: ids.filter(id => o.gone?.includes(number(id))),
        items: ids.filter(id => !o.gone?.includes(number(id))).map(id => ({
          id, sku: `SKU-${number(id)}`, product: 'Cap', variant: number(id) === 1 ? 'Default Title' : 'Large', tracked: true, available: o.soldOut?.includes(number(id)) ? 0 : number(id) * 10,
          // The hub deploys apart from the Worker, and one from before these two fields sends an item without them.
          ...(o.olderHub ? {} : { createdMs: o.madeMs?.[number(id)] ?? 0, oversell: o.oversell?.includes(number(id)) ?? false }),
          incoming: ids.length > (o.manyLocations?.includes(number(id)) ? o.fitting ?? 10 : 30) ? null : 5, vendor: 'Kestrel Supply', unitCost: { minor: 1250, currency: 'USD' },
        })),
      } } }
    }
    const at = args.after === undefined ? 0 : Number(args.after)
    if (args.order !== undefined) {
      const order = sorted[Number(args.order)]!
      const end = at + 5
      return { ok: true, value: { data: { days: [{ date: order.day, units: sum(order.lines.slice(at, end)) }], longOrders: [], nextCursor: end < order.lines.length ? String(end) : null } } }
    }
    const inRange = sorted.map((x, i) => ({ ...x, i })).filter(x => x.day >= (args.from as string) && x.day < (args.to as string))
    const end = at + (o.page ?? 40)
    const page = inRange.slice(at, end)
    const short = page.filter(x => x.lines.length <= 10)
    return { ok: true, value: { data: {
      days: [...new Set(short.map(x => x.day))].map(date => ({ date, units: sum(short.filter(x => x.day === date).flatMap(x => x.lines)) })),
      longOrders: page.filter(x => x.lines.length > 10).map(x => String(x.i)), nextCursor: end < inRange.length ? String(end) : null,
    } } }
  }
  return { hub: { callTool, listTools: async () => ({ ok: true as const, value: [] }) }, calls }
}
const start = (claimedAtMs = NOW): DueTask => ({ id: STOCK_TASK, kind: STOCK_TASK, dueAtMs: claimedAtMs, payload: { slotKey: 'slot-1', claimedAtMs } }) as DueTask
/** Runs the task and every run it re-arms; the runs it took. */
async function drain(hub: unknown, task = start(), nowMs = NOW): Promise<number> {
  for (let n = 1; ; n++) {
    const scheduler = new FakeScheduler()
    await stockReads(task, { nowMs, env: { ...env, HUB: hub } as unknown as Env, scheduler } as unknown as Parameters<typeof stockReads>[1])
    const [next] = scheduler.scheduled
    if (next === undefined) return n
    expect(next.dueAtMs).toBeGreaterThanOrEqual(nowMs + REARM_MS)
    // As the scheduler stores it.
    task = { ...next, payload: JSON.parse(JSON.stringify(next.payload)) } as DueTask
    nowMs = next.dueAtMs
  }
}
const days = async () => Object.fromEntries((await db.prepare('SELECT local_date, units_json FROM stock_sales_days ORDER BY local_date').all<{ local_date: string; units_json: string }>()).results.map(r => [r.local_date, JSON.parse(r.units_json) as Record<string, number>]))
/** What the store sold on each day, added up from its own list. */
const soldOn = (orders: readonly Order[], day: string) => {
  const out: Record<string, number> = {}
  for (const x of orders) if (x.day === day) for (const l of x.lines) out[variant(l.v)] = (out[variant(l.v)] ?? 0) + l.n
  return out
}
const WINDOW = Array.from({ length: 14 }, (_, i) => plusDays(FROM, i))
const LIMITED: HubError = { code: 'rate_limited', message: 'slow down', retryAfterMs: 5_000 }

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM purchase_order_lines'), db.prepare('DELETE FROM purchase_orders'), db.prepare('DELETE FROM stock_sales_days'), db.prepare('DELETE FROM stock_levels'), db.prepare('DELETE FROM stock_out_days'), db.prepare("DELETE FROM settings WHERE key = 'g:tz'"),
    db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', ?, 1, 0, 'system', 'req-tz')").bind(JSON.stringify(TZ))])
})

const order: fc.Arbitrary<Order> = fc.record({
  day: fc.integer({ min: -2, max: 14 }).map(n => plusDays(FROM, n)),
  lines: fc.oneof({ weight: 5, arbitrary: fc.array(fc.record({ v: fc.integer({ min: 1, max: 6 }), n: fc.integer({ min: 1, max: 9 }) }), { minLength: 1, maxLength: 4 }) }, { weight: 1, arbitrary: fc.array(fc.record({ v: fc.integer({ min: 1, max: 6 }), n: fc.integer({ min: 1, max: 9 }) }), { minLength: 11, maxLength: 17 }) }),
})

describe('the stored days (failures 1 and 3)', () => {
  prop.prop([fc.array(order, { maxLength: 30 }), fc.integer({ min: 1, max: 6 }), fc.array(fc.integer({ min: 0, max: 25 }), { maxLength: 4 })], { numRuns: runs('default') })(
    'every stored day is exactly what the store sold that day, whatever the pages and wherever a rate limit falls', async (orders, page, limits) => {
      await db.batch([db.prepare('DELETE FROM stock_sales_days'), db.prepare('DELETE FROM stock_levels')])
      const { hub } = fakeStore(orders, { page, fail: (_n, i) => (limits.includes(i) ? LIMITED : null) })
      const took = await drain(hub)
      expect(took).toBeLessThanOrEqual(MAX_RUNS)
      const stored = await days()
      for (const [day, units] of Object.entries(stored)) expect(units, day).toEqual(soldOn(orders, day))
      // With no more limits than runs to spare, all of it is there: the 14 days and the stock of all they sold.
      if (limits.length < MAX_RUNS) {
        expect(Object.keys(stored)).toEqual(WINDOW)
        const read = await stockRead(db, TZ, TODAY, NOW)
        const sold = new Map<string, number>()
        for (const d of WINDOW) for (const [v, n] of Object.entries(soldOn(orders, d))) sold.set(v, (sold.get(v) ?? 0) + n)
        expect(new Map(read!.variants.map(v => [v.variantId, v.stock.sold]))).toEqual(sold)
      }
    })

  it('a store too big for one run carries on where it stopped, and stops after 3 runs with only whole days stored', async () => {
    const orders = WINDOW.flatMap(day => Array.from({ length: 20 }, () => ({ day, lines: [{ v: 1, n: 1 }] })))
    const { hub, calls } = fakeStore(orders, { page: 2 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await drain(hub)).toBe(MAX_RUNS)
    expect(calls).toHaveLength(120)
    // 120 pages of 2 orders are 12 whole days.
    expect(await days()).toEqual(Object.fromEntries(WINDOW.slice(0, 11).map(d => [d, { [variant(1)]: 20 }])))
    expect(await stockRead(db, TZ, TODAY, NOW)).toBeNull()
    // The next check reads on from the first day missing.
    const next = fakeStore(orders, { page: 40 })
    await drain(next.hub)
    expect(next.calls[0]!.args).toEqual({ tz: TZ, from: WINDOW[11], to: TODAY })
    expect(Object.keys(await days())).toEqual(WINDOW)
  })
})

describe('what is read again (failures 2 and 4)', () => {
  const orders: Order[] = [{ day: '2026-11-10', lines: [{ v: 1, n: 3 }, { v: 2, n: 1 }] }]
  it("a later check of the same day reads only stock; the next day's reads one more day; another zone's days are read again", async () => {
    await drain(fakeStore(orders).hub)
    const later = fakeStore(orders)
    await drain(later.hub, start(NOW + 3_600_000), NOW + 3_600_000)
    expect(later.calls.map(c => c.name)).toEqual(['stock_levels_page'])
    const tomorrow = fakeStore(orders)
    await drain(tomorrow.hub, start(NOW + 86_400_000), NOW + 86_400_000)
    expect(tomorrow.calls[0]).toEqual({ name: 'stock_sales_page', args: { tz: TZ, from: TODAY, to: '2026-11-17' } })
    await db.prepare("UPDATE settings SET value_json = '\"Europe/Berlin\"' WHERE key = 'g:tz'").run()
    const moved = fakeStore(orders)
    await drain(moved.hub)
    expect(moved.calls[0]!.args).toEqual({ tz: 'Europe/Berlin', from: FROM, to: TODAY })
  })
  it('the stock of a product on an open order is read though none sold in the 14 days, so the order is counted', async () => {
    const made = Date.parse('2026-10-20T15:00:00Z')
    const level = (n: number, atMs: number) => db.prepare("INSERT INTO stock_levels (variant_id, gone, sku, title, tracked, available, incoming, vendor, unit_cost_minor, currency, read_at_ms) VALUES (?, 0, NULL, 'Lamp', 1, 0, 0, NULL, NULL, 'USD', ?)").bind(variant(n), atMs)
    await db.batch([
      level(50, made), level(51, made),
      ...[1, 2].flatMap(n => [
        db.prepare("INSERT INTO purchase_orders (number, action_id, supplier, currency, expected_on, closed_why, closed_by, closed_at_ms, created_by, created_at_ms) VALUES (?, ?, 'Kestrel Supply', 'USD', '2026-11-30', ?, ?, ?, 'm_system', ?)")
          .bind(n, `ac_${n}`, ...(n === 1 ? [null, null, null] : ['cancelled', 'm_system', made]), made),
        db.prepare("INSERT INTO purchase_order_lines (order_number, variant_id, sku, title, quantity, unit_cost_minor, stock_before, stock_on) VALUES (?, ?, NULL, 'Lamp', 500, 100, 0, '2026-10-20')").bind(n, variant(49 + n)),
      ]),
    ])
    // Not read since the check began: no count, never a count from the old stock.
    expect((await openOrders(db, TZ, TODAY, NOW))[0]!.lines).toEqual([{ variantId: variant(50), quantity: 500, cameIn: null, arrived: false }])
    const { hub, calls } = fakeStore(orders)
    await drain(hub)
    // The closed order's product isn't asked for.
    expect(calls.filter(c => c.name === 'stock_levels_page').map(c => c.args.ids)).toEqual([[variant(1), variant(2), variant(50)]])
    expect((await stockRead(db, TZ, TODAY, NOW))!.orders).toMatchObject([{ number: 1, arrived: true, lines: [{ cameIn: 500 }] }])
  })
  it("an order cancelled after its day was stored stops counting at the next day's first check, and that day's later checks read no sales", async () => {
    await drain(fakeStore([...orders, { day: '2026-11-12', lines: [{ v: 1, n: 500 }] }]).hub)
    expect((await stockRead(db, TZ, TODAY, NOW))!.variants.map(v => v.stock.sold)).toEqual([503, 1])
    // The store no longer counts the cancelled order, and an order it was given late names a product nobody had bought.
    const now = [...orders, { day: '2026-11-13', lines: [{ v: 7, n: 2 }] }]
    const at = NOW + 86_400_000
    const { hub, calls } = fakeStore(now)
    await drain(hub, start(at), at)
    // The new day and its stock first, so a store too big to read again still has them.
    expect(calls.map(c => c.args)).toEqual([{ tz: TZ, from: TODAY, to: '2026-11-17' }, { ids: [variant(1), variant(2)] }, ...[['2026-11-13', TODAY], ['2026-11-10', '2026-11-13'], ['2026-11-07', '2026-11-10'], ['2026-11-04', '2026-11-07'], ['2026-11-03', '2026-11-04']].flatMap(([from, to], i) => [{ tz: TZ, from, to }, ...(i === 0 ? [{ ids: [variant(7)] }] : [])])])
    expect((await stockRead(db, TZ, '2026-11-17', at))!.variants.map(v => [v.variantId, v.stock.sold])).toEqual([[variant(1), 3], [variant(2), 1], [variant(7), 2]])
    const later = fakeStore(now)
    await drain(later.hub, start(at + 3_600_000), at + 3_600_000)
    expect(later.calls.map(c => c.name)).toEqual(['stock_levels_page'])
  })
  it('a store too big to read again in one check keeps the days it had, has its plan, and reads on at the next check', async () => {
    const big = (n: number) => WINDOW.flatMap(day => Array.from({ length: n }, () => ({ day, lines: [{ v: 1, n: 1 }] })))
    await drain(fakeStore(big(20)).hub)
    const at = NOW + 86_400_000
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // 10 of each day's 20 were cancelled since. A run reads 10 pages again at most, beside the check's own reads.
    const { hub, calls } = fakeStore(big(10), { page: 2 })
    expect(await drain(hub, start(at), at)).toBe(MAX_RUNS)
    expect(calls.filter(c => c.name === 'stock_sales_page')).toHaveLength(31)
    const stored = await days()
    // The newest first.
    expect([stored['2026-11-15'], stored['2026-11-03']]).toEqual([{ [variant(1)]: 10 }, { [variant(1)]: 20 }])
    expect(await stockRead(db, TZ, '2026-11-17', at)).not.toBeNull()
    for (let n = 1; n < 4; n++) await drain(fakeStore(big(10), { page: 2 }).hub, start(at + n * 3_600_000), at + n * 3_600_000)
    expect((await stockRead(db, TZ, '2026-11-17', at + 3 * 3_600_000))!.variants.map(v => v.stock.sold)).toEqual([130])
  })
  it.each([
    ['a later page', 'upstream_unavailable', 4], ['a later page', 'rate_limited', 4], ["the late product's stock", 'upstream_unavailable', 5],
  ] as const)('a read again that stops at %s (%s) leaves the plan the check already had', async (_name, code, at) => {
    await drain(fakeStore(orders).hub)
    const next = NOW + 86_400_000
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // An older order changed since to name a product nobody else bought; the store then answers no more.
    const changed = [...orders, { day: '2026-11-13', lines: [{ v: 7, n: 2 }] }, { day: '2026-11-14', lines: [{ v: 1, n: 1 }] }, { day: '2026-11-15', lines: [{ v: 1, n: 1 }] }]
    await drain(fakeStore(changed, { page: 1, fail: (_n, i) => (i >= at ? { code, message: code } : null) }).hub, start(next), next)
    expect((await stockRead(db, TZ, '2026-11-17', next))?.variants.map(v => [v.variantId, v.stock.sold])).toEqual([[variant(1), 3], [variant(2), 1]])
  })
  it.each([['11 to 40', 10, 130], ['41 to 140', 3, 130], ['more', 1, 100]])('a store that keeps every product at many locations (%s) has all its stock read in one check', async (_name, fitting, n) => {
    const all = Array.from({ length: n }, (_, i) => i + 1)
    const { hub } = fakeStore(all.map(v => ({ day: '2026-11-10', lines: [{ v, n: 1 }] })), { manyLocations: all, fitting })
    await drain(hub)
    expect((await stockRead(db, TZ, TODAY, NOW))?.variants).toHaveLength(n)
  })
  it("a variant at many locations is read alone, a deleted one is marked, and a product's only variant takes no title of its own", async () => {
    const { hub, calls } = fakeStore([{ day: '2026-11-10', lines: [1, 2, 3].map(v => ({ v, n: 1 })) }], { manyLocations: [2], fitting: 1, gone: [3] })
    await drain(hub)
    expect(calls.slice(1).map(c => c.args.ids)).toEqual([[variant(1), variant(2), variant(3)], [variant(2)]])
    const rows = (await db.prepare('SELECT variant_id, gone, title, available, incoming, unit_cost_minor, read_at_ms FROM stock_levels ORDER BY variant_id').all()).results
    expect(rows).toEqual([
      { variant_id: variant(1), gone: 0, title: 'Cap', available: 10, incoming: 5, unit_cost_minor: 1250, read_at_ms: NOW },
      { variant_id: variant(2), gone: 0, title: 'Cap, Large', available: 20, incoming: 5, unit_cost_minor: 1250, read_at_ms: NOW },
      { variant_id: variant(3), gone: 1, title: '', available: 0, incoming: 0, unit_cost_minor: null, read_at_ms: NOW },
    ])
    expect((await stockRead(db, TZ, TODAY, NOW))!.variants.map(v => v.variantId)).toEqual([variant(1), variant(2)])
    // Stock from before a check isn't that check's.
    expect(await stockRead(db, TZ, TODAY, NOW + 1)).toBeNull()
  })
})

describe('the days a variant could sell', () => {
  it('leaves out the days it was seen sold out or was not made yet, never one it sold on or one of a variant that sells at zero', async () => {
    const DAY = 86_400_000
    // 1 and 2 sold the first week; 3 was made on Nov 12 and sold from then, and once before (an import).
    const orders: Order[] = [
      ...WINDOW.slice(0, 7).map(day => ({ day, lines: [{ v: 1, n: 21 }, { v: 2, n: 1 }] })),
      ...['2026-11-03', '2026-11-13'].map(day => ({ day, lines: [{ v: 3, n: 4 }] })),
    ]
    const store = { soldOut: [1, 2], oversell: [2], madeMs: { 3: Date.parse('2026-11-12T17:00:00Z') } }
    for (let back = 7; back >= 0; back--) await drain(fakeStore(orders.filter(x => x.day < plusDays(TODAY, -back)), store).hub, start(NOW - back * DAY), NOW - back * DAY)
    const read = (await stockRead(db, TZ, TODAY, NOW))!
    // 1: the seven days it sold. 2: all 14. 3: Nov 12 to 15, and Nov 3 for its sale.
    expect(read.variants.map(v => [v.variantId, v.stock.sold, v.stock.days])).toEqual([[variant(1), 147, 7], [variant(2), 7, undefined], [variant(3), 8, 5]])
  })
})

describe('a hub from before this release', () => {
  it('has its stock stored, with no day called sold out and the made date read earlier kept', async () => {
    const orders: Order[] = [{ day: '2026-11-10', lines: [{ v: 1, n: 3 }] }]
    const made = Date.parse('2026-10-20T15:00:00Z')
    await drain(fakeStore(orders, { madeMs: { 1: made } }).hub)
    const at = NOW + 3_600_000
    await drain(fakeStore(orders, { olderHub: true, soldOut: [1] }).hub, start(at), at)
    expect((await db.prepare('SELECT variant_id, available, read_at_ms, created_ms FROM stock_levels').all()).results).toEqual([{ variant_id: variant(1), available: 0, read_at_ms: at, created_ms: made }])
    expect((await db.prepare('SELECT * FROM stock_out_days').all()).results).toEqual([])
  })
})

describe('a store that cannot be read (failure 5)', () => {
  it.each(['paused', 'not_configured', 'upstream_unavailable'] as const)('%s: nothing is written and nothing re-arms', async code => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    log.mockClear()
    expect(await drain(fakeStore([], { fail: () => ({ code, message: code }) }).hub)).toBe(1)
    expect(await days()).toEqual({})
    expect(log).toHaveBeenCalledTimes(code === 'not_configured' ? 0 : 1)
  })
  it.each(['invalid_args', 'unknown_tool'] as const)('%s is our own mistake and throws', async code => {
    await expect(drain(fakeStore([], { fail: () => ({ code, message: code }) }).hub)).rejects.toThrow(code)
  })
  it('a broken re-arm payload throws, never a first run in its place', async () => {
    await expect(drain(fakeStore([]).hub, { ...start(), payload: { slotKey: 's', claimedAtMs: NOW, run: 2 } } as DueTask)).rejects.toThrow()
  })
})
