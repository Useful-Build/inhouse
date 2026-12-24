// The `today-figures` task over the migrated test D1 (Today build 2, PR 3; plan sections 2 and 5). The hub is a fake store
// answering the three figure tools' pages as PR 2's tools do (per local day, minor units, a cursor; the tools' own tests
// pin that mapping in the hub's suite), refusing any argument the tools don't take. Ways it can fail:
//  1. the sums aren't the store's: a 23- or 25-hour day splits or doubles an order, a JPY, USD or KWD amount is off by a
//     power of ten, a test or cancelled order counts, the window isn't D-7..D-1 and D-14..D-8 (property, against an oracle
//     that buckets with another formatter);
//  2. a day not read counts as 0: a refused read, or a stored day with a figure null, gives a number instead of null;
//  3. the share is a number on zero sales, or mixed currencies give a sum;
//  4. a big store isn't filled over runs (no re-arm, a lost cursor, more than 3 runs, a store too big for one check
//     never filling) or a rate limit doesn't re-arm, or re-arms past 3 runs;
//  5. an order with more than 10 refunds leaves its days' refunds counted short instead of null;
//  6. a row of another zone is used, a read day is read again, stored days in two currencies are summed, or a hub with
//     no Shopify (or paused) gets anything written;
//  7. our own mistake (a tool or argument the hub refuses, a broken re-arm payload) becomes a quiet null or a restart.
import fc from 'fast-check'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubError, HubResult } from '../../hub/index/contract.ts'
import type { TodaySummary } from '../../shared/contract/today.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { intlZone } from '../routines/slots.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { FIGURES_TASK, MAX_RUNS, REARM_MS, RUN_PAGES, todayFigures } from './figures-task.ts'
import { addDays } from './figures.ts'

const db = env.DB

interface Refund { createdAt: string; amount: string }
interface Order {
  id: number
  processedAt: string
  total: string
  currency: string
  test: boolean
  cancelledAt: string | null
  financial: 'PAID' | 'PENDING' | 'REFUNDED' | 'PARTIALLY_REFUNDED'
  fulfillment: 'UNFULFILLED' | 'PARTIALLY_FULFILLED' | 'ON_HOLD' | 'FULFILLED'
  refunds: Refund[]
}
type Tool = 'figures_sales_page' | 'figures_refunds_page' | 'figures_waiting_page'
interface HubOptions {
  /** Orders a page (the hub's own pages are 250 and 25; small pages make paging happen). */
  page?: number
  /** An error for a tool's nth call (0-based, across the test), or null to answer. */
  fail?: Partial<Record<Tool, (n: number) => HubError | null>>
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const msOf = (s: string) => Date.parse(s)
const updatedOf = (o: Order) => Math.max(msOf(o.processedAt), ...o.refunds.map(r => msOf(r.createdAt)))

const formatters = new Map<string, Intl.DateTimeFormat>()
/** The local date of an instant, with a formatter of its own (en-CA prints YYYY-MM-DD). */
function dateIn(ms: number, tz: string): string {
  let f = formatters.get(tz)
  if (f === undefined) formatters.set(tz, f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }))
  return f.format(ms)
}
/** The first second whose local date is `date` or later (binary search over a day either side of UTC midnight). */
function dayStart(date: string, tz: string): number {
  let lo = Date.parse(`${date}T00:00:00Z`) / 1000 - 15 * 3600
  let hi = lo + 28 * 3600
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (dateIn(mid * 1000, tz) >= date) hi = mid
    else lo = mid
  }
  return hi * 1000
}
const ARGS: Record<Tool, string[]> = { figures_sales_page: ['tz', 'from', 'to', 'after'], figures_refunds_page: ['tz', 'from', 'to', 'after'], figures_waiting_page: ['after'] }
/** One page's days as the tools answer them: per local day the minor sum and a count; every minor null when mixed. */
function daysOf(entries: { ms: number; minor: number; currency: string }[], tz: string) {
  const days = new Map<string, [number, number]>()
  const currencies = new Set(entries.map(e => e.currency))
  for (const e of entries) {
    const d = dateIn(e.ms, tz)
    const [m, c] = days.get(d) ?? [0, 0]
    days.set(d, [m + e.minor, c + 1])
  }
  const mixed = currencies.size > 1
  return {
    days: [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, [m, c]]) => ({ date, minor: mixed ? null : m, count: c })),
    currency: currencies.size === 1 ? [...currencies][0]! : null,
    mixedCurrency: mixed,
  }
}

/** A fake hub over `store`: Shopify's filters, sort and paging, and the tools' sums, written here. */
function fakeHub(store: readonly Order[], o: HubOptions = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const counts: Record<string, number> = {}
  const pageOf = <T>(rows: T[], after: unknown) => {
    const size = o.page ?? 250
    const from = after === undefined ? 0 : Number(String(after).slice(1))
    const nodes = rows.slice(from, from + size)
    const end = from + nodes.length
    return { nodes, next: end < rows.length ? `o${end}` : null }
  }
  const live = (x: Order) => !x.test && x.cancelledAt === null
  const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
  const callTool = async (_scope: CallerScope, name: string, args: Record<string, unknown>): Promise<HubResult<{ data: unknown }>> => {
    calls.push({ name, args })
    if (!Object.hasOwn(ARGS, name)) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
    for (const k of Object.keys(args)) if (!ARGS[name as Tool].includes(k)) return { ok: false, error: { code: 'invalid_args', message: k } }
    const n = counts[name] ?? 0
    counts[name] = n + 1
    const e = o.fail?.[name as Tool]?.(n) ?? null
    if (e !== null) return { ok: false, error: e }
    const tz = args.tz as string
    if (name === 'figures_sales_page') {
      const [start, end] = [dayStart(args.from as string, tz), dayStart(args.to as string, tz)]
      const rows = store.filter(x => msOf(x.processedAt) >= start && msOf(x.processedAt) < end).sort((a, b) => msOf(a.processedAt) - msOf(b.processedAt) || a.id - b.id)
      const p = pageOf(rows, args.after)
      const d = daysOf(p.nodes.filter(live).map(x => ({ ms: msOf(x.processedAt), minor: minorOf(x.total, x.currency), currency: x.currency })), tz)
      return { ok: true, value: { data: { ...d, days: d.days.map(x => ({ date: x.date, minor: x.minor, orders: x.count })), nextCursor: p.next } } }
    }
    if (name === 'figures_refunds_page') {
      const [start, end] = [dayStart(args.from as string, tz), dayStart(args.to as string, tz)]
      const rows = store.filter(x => (x.financial === 'REFUNDED' || x.financial === 'PARTIALLY_REFUNDED') && updatedOf(x) >= start).sort((a, b) => a.id - b.id)
      const p = pageOf(rows, args.after)
      const over = p.nodes.filter(x => live(x) && x.refunds.length > 10)
      const read = p.nodes.filter(live).flatMap(x => x.refunds.slice(0, 10).map(r => ({ ms: msOf(r.createdAt), minor: minorOf(r.amount, x.currency), currency: x.currency })))
      const d = daysOf(read.filter(r => r.ms >= start && r.ms < end), tz)
      const overMs = over.length === 0 ? null : Math.min(...over.map(x => msOf(x.processedAt)))
      return {
        ok: true,
        value: { data: { ...d, days: d.days.map(x => ({ date: x.date, minor: x.minor, refunds: x.count })), ordersOverRefundCap: over.length, overCapFrom: overMs === null ? null : instant(overMs), undatedRefunds: 0, nextCursor: p.next } },
      }
    }
    const rows = store.filter(x => (x.financial === 'PAID' || x.financial === 'PARTIALLY_REFUNDED') && x.fulfillment !== 'FULFILLED').sort((a, b) => msOf(a.processedAt) - msOf(b.processedAt) || a.id - b.id)
    const p = pageOf(rows, args.after)
    const counted = p.nodes.filter(live)
    return { ok: true, value: { data: { count: counted.length, oldest: counted.length === 0 ? null : instant(Math.min(...counted.map(x => msOf(x.processedAt)))), nextCursor: p.next } } }
  }
  return { hub: { callTool, listTools: async () => ({ ok: true as const, value: [] }) }, calls }
}

const setZone = (tz: string) => db.prepare(
  "INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', ?, 1, 0, 'system', 'req-tz') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json",
).bind(JSON.stringify(tz)).run()

const task = (payload: unknown): DueTask => ({ id: FIGURES_TASK, kind: FIGURES_TASK, gen: 1, dueAtMs: 0, payload, attempts: 0 })

/** Runs a check's figures as the scheduler would: the first run, then each re-arm it scheduled. Returns the runs taken. */
async function runCheck(hub: unknown, nowMs: number, scheduler = new FakeScheduler()): Promise<{ runs: number; scheduler: FakeScheduler }> {
  let payload: unknown = { slotKey: 'routine-morning-check|2026-01-01|06:00' }
  let now = nowMs
  for (let runs = 1; ; runs++) {
    const before = scheduler.scheduled.length
    expect(await todayFigures(task(payload), { nowMs: now, env: { DB: db, HUB: hub } as unknown as Env, scheduler })).toEqual({ done: true })
    const next = scheduler.scheduled.slice(before).find(t => t.kind === FIGURES_TASK)
    if (next === undefined) return { runs, scheduler }
    expect(runs, 'at most 3 runs a check').toBeLessThan(MAX_RUNS)
    expect(next.dueAtMs).toBeGreaterThanOrEqual(now + REARM_MS)
    payload = next.payload
    now = next.dueAtMs
  }
}

const stored = async (): Promise<TodaySummary | null> => {
  const r = await db.prepare('SELECT summary_json FROM today_summaries ORDER BY as_of_ms DESC LIMIT 1').first<{ summary_json: string }>()
  return r === null ? null : (JSON.parse(r.summary_json) as TodaySummary)
}
type Row = { local_date: string; tz: string; currency: string | null; sales_minor: number | null; sales_orders: number | null; refunds_minor: number | null; refunds_count: number | null }
const dayRows = async () => (await db.prepare('SELECT local_date, tz, currency, sales_minor, sales_orders, refunds_minor, refunds_count FROM today_figure_days ORDER BY local_date').all<Row>()).results

// ---- The oracle: written from the definitions, sharing no code with the task or the hub's bucketing. ----
const EXP: Record<string, number> = { JPY: 0, USD: 2, KWD: 3, EUR: 2 }
/** A decimal amount in its currency's minor unit, by string arithmetic. */
function minorOf(amount: string, currency: string): number {
  const [whole, frac = ''] = amount.split('.')
  const e = EXP[currency]!
  return Number(`${whole}${frac.padEnd(e, '0').slice(0, e)}`)
}
/** A minor amount as Shopify prints it: JPY with one zero after the point, as its Decimal does. */
const amountOf = (minor: number, currency: string) => {
  const e = EXP[currency]!
  if (e === 0) return `${minor}.0`
  const s = String(minor).padStart(e + 1, '0')
  return `${s.slice(0, -e)}.${s.slice(-e)}`
}
function oracle(store: readonly Order[], tz: string, nowMs: number) {
  const zone = intlZone(tz)
  const today = zone(nowMs).date
  const last = new Set(Array.from({ length: 7 }, (_, i) => addDays(today, i - 7)))
  const before = new Set(Array.from({ length: 7 }, (_, i) => addDays(today, i - 14)))
  const live = store.filter(o => !o.test && o.cancelledAt === null)
  const salesIn = (days: Set<string>) => live.filter(o => days.has(zone(msOf(o.processedAt)).date)).reduce((s, o) => s + minorOf(o.total, o.currency), 0)
  const refundsIn = (days: Set<string>) => live.flatMap(o => o.refunds.map(r => ({ r, o }))).filter(x => days.has(zone(msOf(x.r.createdAt)).date)).reduce((s, x) => s + minorOf(x.r.amount, x.o.currency), 0)
  const any = live.some(o => last.has(zone(msOf(o.processedAt)).date) || before.has(zone(msOf(o.processedAt)).date))
    || live.some(o => o.refunds.some(r => last.has(zone(msOf(r.createdAt)).date) || before.has(zone(msOf(r.createdAt)).date)))
  const currency = any ? store[0]!.currency : 'USD'
  const sales = salesIn(last)
  const refunds = refundsIn(last)
  const waiting = live.filter(o => (o.financial === 'PAID' || o.financial === 'PARTIALLY_REFUNDED') && o.fulfillment !== 'FULFILLED')
  return {
    sales: { total: { minor: sales, currency }, previous: { minor: salesIn(before), currency } },
    refunds: { total: { minor: refunds, currency }, shareOfSales: sales > 0 ? refunds / sales : null },
    waiting: { count: waiting.length, oldestMs: waiting.length === 0 ? null : Math.min(...waiting.map(o => msOf(o.processedAt))) },
  }
}

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM today_figure_days'), db.prepare('DELETE FROM today_summaries')])
})
afterEach(async () => {
  await db.prepare("DELETE FROM settings WHERE owner = 'brand' AND key IN ('g:tz', 's:currency')").run()
})

/** Checks taken just after a daylight saving change, so the window holds a 23- or 25-hour day (and a zone with none). */
const CASES = [
  { tz: 'America/New_York', nowIso: '2026-11-05T15:00:00Z' }, // 2026-11-01 is 25 hours
  { tz: 'America/New_York', nowIso: '2026-03-12T15:00:00Z' }, // 2026-03-08 is 23 hours
  { tz: 'Europe/Berlin', nowIso: '2026-04-02T10:00:00Z' }, // 2026-03-29 is 23 hours
  { tz: 'Europe/Berlin', nowIso: '2026-10-30T10:00:00Z' }, // 2026-10-25 is 25 hours
  { tz: 'Australia/Lord_Howe', nowIso: '2026-10-08T03:00:00Z' }, // a 30-minute change on 2026-10-04
  { tz: 'Asia/Kolkata', nowIso: '2026-06-10T08:00:00Z' }, // no change
]

describe('figures math (property): the store\'s sums by brand-local day', () => {
  const storeArb = fc.record({
    c: fc.constantFrom(...CASES),
    currency: fc.constantFrom('JPY', 'USD', 'KWD'),
    page: fc.integer({ min: 2, max: 9 }),
    orders: fc.array(fc.record({
      // Either anywhere from 16 days back to now, or within 2 hours of a local midnight in the window.
      at: fc.oneof(fc.record({ k: fc.constant('any' as const), f: fc.double({ min: 0, max: 1, noNaN: true }) }), fc.record({ k: fc.constant('midnight' as const), day: fc.integer({ min: 0, max: 15 }), off: fc.integer({ min: -7200, max: 7200 }) })),
      minor: fc.integer({ min: 0, max: 5_000_000 }),
      test: fc.integer({ min: 0, max: 9 }).map(n => n === 0),
      cancelled: fc.integer({ min: 0, max: 9 }).map(n => n === 0),
      financial: fc.constantFrom('PAID' as const, 'PENDING' as const, 'REFUNDED' as const, 'PARTIALLY_REFUNDED' as const),
      fulfillment: fc.constantFrom('UNFULFILLED' as const, 'PARTIALLY_FULFILLED' as const, 'ON_HOLD' as const, 'FULFILLED' as const),
      refunds: fc.array(fc.record({ after: fc.integer({ min: 0, max: 5 * 86_400 }), share: fc.double({ min: 0, max: 0.5, noNaN: true }) }), { maxLength: 3 }),
    }), { maxLength: 30 }),
  })

  it('sales, the week before, refunds, their share and the waiting orders match the oracle across 23- and 25-hour days, in JPY, USD and KWD', async () => {
    await fc.assert(fc.asyncProperty(storeArb, async s => {
      await db.batch([db.prepare('DELETE FROM today_figure_days'), db.prepare('DELETE FROM today_summaries')])
      const nowMs = msOf(s.c.nowIso)
      await setZone(s.c.tz)
      const today = intlZone(s.c.tz)(nowMs).date
      const from = dayStart(addDays(today, -16), s.c.tz)
      const store: Order[] = s.orders.map((x, i) => {
        const at = x.at.k === 'any' ? from + Math.floor(x.at.f * (nowMs - 1 - from)) : Math.min(nowMs - 1, dayStart(addDays(today, -x.at.day), s.c.tz) + x.at.off * 1000)
        const refunds = x.financial === 'REFUNDED' || x.financial === 'PARTIALLY_REFUNDED'
          ? x.refunds.map(r => ({ createdAt: iso(Math.min(nowMs - 1, at + r.after * 1000)), amount: amountOf(Math.floor(x.minor * r.share), s.currency) }))
          : []
        return {
          id: i + 1, processedAt: iso(at), total: amountOf(x.minor, s.currency), currency: s.currency, test: x.test, cancelledAt: x.cancelled ? iso(at) : null,
          financial: x.financial, fulfillment: x.fulfillment, refunds,
        }
      })
      const { hub } = fakeHub(store, { page: s.page })
      await runCheck(hub, nowMs)
      const want = oracle(store, s.c.tz, nowMs)
      const got = await stored()
      expect(got).toEqual({
        tool: 'shopify', asOf: expect.anything(), sales: want.sales, refunds: want.refunds,
        waiting: { count: want.waiting.count, oldestPaidAt: want.waiting.oldestMs === null ? null : { iso: new Date(want.waiting.oldestMs).toISOString(), ms: want.waiting.oldestMs } },
      })
      // Every day of the window read in this zone: a sum and its count, never a gap.
      const rows = await dayRows()
      expect(rows.map(r => r.local_date)).toEqual(Array.from({ length: 14 }, (_, i) => addDays(today, i - 14)))
      for (const r of rows) {
        expect(r.tz).toBe(s.c.tz)
        expect(r.sales_minor).not.toBeNull()
        expect(r.refunds_minor).not.toBeNull()
      }
    }), { numRuns: 100 })
  })
})

const NOW = msOf('2026-06-10T15:00:00Z') // 11:00 in New York (the default zone); D is 2026-06-10
const TODAY = '2026-06-10'
let nextId = 1
const order = (localIsoUtc: string, minor: number, over: Partial<Order> = {}): Order => ({
  id: nextId++, processedAt: localIsoUtc, total: amountOf(minor, over.currency ?? 'USD'), currency: 'USD', test: false, cancelledAt: null, financial: 'PAID', fulfillment: 'FULFILLED', refunds: [], ...over,
})
/** One $10.00 order at noon UTC on each day of the window. */
const everyDay = () => Array.from({ length: 14 }, (_, i) => order(`${addDays(TODAY, i - 14)}T16:00:00Z`, 1000))

describe('figures: unread days are null, never 0', () => {
  it('a refused sales read leaves sales null and its days unread; refunds and waiting are still there', async () => {
    const { hub } = fakeHub(everyDay(), { fail: { figures_sales_page: () => ({ code: 'credentials_rejected', message: 'x' }) } })
    await runCheck(hub, NOW)
    const got = await stored()
    expect(got?.sales).toBeNull()
    expect(got?.refunds).toEqual({ total: { minor: 0, currency: 'USD' }, shareOfSales: null })
    expect(got?.waiting).toEqual({ count: 0, oldestPaidAt: null })
    expect((await dayRows()).every(r => r.sales_minor === null && r.refunds_minor === 0)).toBe(true)
  })

  it('one stored day with sales null and a read that fails: sales null, not the other 13 days summed', async () => {
    const { hub: ok } = fakeHub(everyDay())
    await runCheck(ok, NOW)
    expect((await stored())?.sales).toEqual({ total: { minor: 7000, currency: 'USD' }, previous: { minor: 7000, currency: 'USD' } })
    await db.prepare('UPDATE today_figure_days SET sales_minor = NULL, sales_orders = NULL WHERE local_date = ?').bind(addDays(TODAY, -3)).run()
    const { hub: refused, calls } = fakeHub(everyDay(), { fail: { figures_sales_page: () => ({ code: 'upstream_unavailable', message: 'x' }) } })
    await runCheck(refused, NOW + 60_000)
    // Only the unread day onwards was asked for, and the summary has no sales; the week before is still known, but
    // `previous` comes only with a total.
    expect(calls.filter(c => c.name === 'figures_sales_page').map(c => c.args.from)).toEqual([addDays(TODAY, -3)])
    expect((await stored())?.sales).toBeNull()
  })

  it('a later check reads only the days still unread, and the zero of a day with no orders is a read zero', async () => {
    const store = [order(`${addDays(TODAY, -2)}T16:00:00Z`, 2500)]
    const { hub } = fakeHub(store)
    await runCheck(hub, NOW)
    expect((await stored())?.sales).toEqual({ total: { minor: 2500, currency: 'USD' }, previous: { minor: 0, currency: 'USD' } })
    const { hub: again, calls } = fakeHub(store)
    await runCheck(again, NOW + 3_600_000)
    expect(calls.map(c => c.name)).toEqual(['figures_waiting_page'])
  })

  it('an order cancelled and refunded after its day was stored leaves sales and refunds alike from the next day on, and is read again once a day', async () => {
    const kept = order(`${addDays(TODAY, -2)}T16:00:00Z`, 2500)
    const live = order(`${addDays(TODAY, -1)}T16:00:00Z`, 9000)
    await runCheck(fakeHub([kept, live]).hub, NOW)
    expect((await stored())?.sales?.total).toEqual({ minor: 11_500, currency: 'USD' })
    const cancelled: Order = { ...live, cancelledAt: `${TODAY}T18:00:00Z`, financial: 'REFUNDED', refunds: [{ createdAt: `${TODAY}T18:00:00Z`, amount: '90.00' }] }
    const next = NOW + 86_400_000
    const { hub, calls } = fakeHub([kept, cancelled])
    await runCheck(hub, next)
    expect(await stored()).toMatchObject({ sales: { total: { minor: 2500 } }, refunds: { total: { minor: 0 } } })
    // The new day comes before the days read again, the newest of those first, and their refunds aren't read again.
    expect(calls.map(c => [c.name, c.args.from, c.args.to])).toEqual([
      ['figures_sales_page', TODAY, addDays(TODAY, 1)], ['figures_refunds_page', TODAY, addDays(TODAY, 1)], ['figures_waiting_page', undefined, undefined],
      ...[[-4, 0], [-8, -4], [-12, -8], [-13, -12]].map(([from, to]) => ['figures_sales_page', addDays(TODAY, from!), addDays(TODAY, to!)]),
    ])
    const later = fakeHub([kept, cancelled])
    await runCheck(later.hub, next + 3_600_000)
    expect(later.calls.map(c => c.name)).toEqual(['figures_waiting_page'])
  })

  it('a store too big to read again in one check keeps the days it had, and has the new day', async () => {
    const each = (n: number) => Array.from({ length: 14 }, (_, d) => Array.from({ length: n }, () => order(`${addDays(TODAY, -1 - d)}T16:00:00Z`, 100))).flat()
    await runCheck(fakeHub(each(20)).hub, NOW)
    const next = NOW + 86_400_000
    const { runs } = await runCheck(fakeHub([...each(10), order(`${TODAY}T16:00:00Z`, 100)], { page: 1 }).hub, next)
    expect(runs).toBe(MAX_RUNS)
    const rows = (await dayRows()).filter(r => r.local_date > addDays(TODAY, -14))
    expect([...new Set(rows.map(r => r.sales_minor))]).toEqual([2000, 1000, 100])
    expect((await stored())?.sales).not.toBeNull()
  })

  it('zero sales: the share is null and refunds still show', async () => {
    const store = [order(`${addDays(TODAY, -20)}T16:00:00Z`, 5000, { financial: 'PARTIALLY_REFUNDED', refunds: [{ createdAt: `${addDays(TODAY, -2)}T16:00:00Z`, amount: '12.00' }] })]
    const { hub } = fakeHub(store)
    await runCheck(hub, NOW)
    const got = await stored()
    expect(got?.sales).toEqual({ total: { minor: 0, currency: 'USD' }, previous: { minor: 0, currency: 'USD' } })
    expect(got?.refunds).toEqual({ total: { minor: 1200, currency: 'USD' }, shareOfSales: null })
  })

  it('sales in mixed currencies give null sales (their days stay unread); refunds and waiting still show', async () => {
    const store = [order(`${addDays(TODAY, -2)}T16:00:00Z`, 2500), order(`${addDays(TODAY, -3)}T16:00:00Z`, 2500, { currency: 'EUR' })]
    const { hub } = fakeHub(store)
    await runCheck(hub, NOW)
    const got = await stored()
    expect(got?.sales).toBeNull()
    expect(got?.refunds).toEqual({ total: { minor: 0, currency: 'USD' }, shareOfSales: null })
    expect(got?.waiting).toEqual({ count: 0, oldestPaidAt: null })
    expect((await dayRows()).every(r => r.sales_minor === null)).toBe(true)
  })

  it('an order with more than 10 refunds leaves refunds null from its day on, never a short total', async () => {
    const refunds = Array.from({ length: 12 }, (_, i) => ({ createdAt: `${addDays(TODAY, -5)}T1${i % 10}:00:00Z`, amount: '1.00' }))
    const store = [order(`${addDays(TODAY, -6)}T16:00:00Z`, 50_000, { financial: 'PARTIALLY_REFUNDED', refunds })]
    const { hub } = fakeHub(store)
    await runCheck(hub, NOW)
    const got = await stored()
    expect(got?.refunds).toBeNull()
    expect(got?.sales).toEqual({ total: { minor: 50_000, currency: 'USD' }, previous: { minor: 0, currency: 'USD' } })
    const rows = await dayRows()
    expect(rows.filter(r => r.refunds_minor === null).map(r => r.local_date)).toEqual(Array.from({ length: 6 }, (_, i) => addDays(TODAY, i - 6)))
  })

  it('every read refused: no summary is written', async () => {
    const refuse = () => ({ code: 'credentials_rejected' as const, message: 'x' })
    const { hub } = fakeHub(everyDay(), { fail: { figures_sales_page: refuse, figures_refunds_page: refuse, figures_waiting_page: refuse } })
    await runCheck(hub, NOW)
    expect(await stored()).toBeNull()
  })
})

describe('figures: big stores, rate limits, zones and no Shopify', () => {
  it('a store past one run\'s pages fills over re-armed runs with its cursor, and the sums are whole', async () => {
    const store = Array.from({ length: 60 }, (_, i) => order(`${addDays(TODAY, -1 - (i % 14))}T1${i % 10}:00:00Z`, 100 + i))
    const { hub, calls } = fakeHub(store, { page: 1 })
    const { runs } = await runCheck(hub, NOW)
    expect(runs).toBeGreaterThan(1)
    const pages = calls.filter(c => c.name === 'figures_sales_page')
    expect(pages.length).toBe(60) // 60 one-order pages, none read twice
    const want = oracle(store, 'America/New_York', NOW)
    expect((await stored())?.sales).toEqual(want.sales)
  })

  it('past 3 runs, what is still unread is null for this check; the sales days it passed are stored, so the next check finishes', async () => {
    const store = Array.from({ length: 3 * RUN_PAGES + 5 }, (_, i) => order(`${addDays(TODAY, -1 - (i % 7))}T16:${String(i % 60).padStart(2, '0')}:00Z`, 100))
    const { hub, calls } = fakeHub(store, { page: 1 })
    const { runs } = await runCheck(hub, NOW)
    expect(runs).toBe(MAX_RUNS)
    // Sales never finished, so refunds and waiting never began: no figure, no summary.
    expect(await stored()).toBeNull()
    // Every day before the newest one counted is whole (pages come oldest first) and stored; the newest isn't.
    const pages = calls.filter(c => c.name === 'figures_sales_page')
    expect(pages).toHaveLength(3 * RUN_PAGES)
    const sorted = [...store].sort((a, b) => msOf(a.processedAt) - msOf(b.processedAt) || a.id - b.id)
    const newest = intlZone('America/New_York')(msOf(sorted[3 * RUN_PAGES - 1]!.processedAt)).date
    const rows = await dayRows()
    expect(rows.map(r => r.local_date)).toEqual(Array.from({ length: 14 }, (_, i) => addDays(TODAY, i - 14)).filter(d => d < newest))
    const zone = intlZone('America/New_York')
    for (const r of rows) expect(r.sales_minor).toBe(store.filter(o => zone(msOf(o.processedAt)).date === r.local_date).length * 100)
    // The next check reads from the first day still unread, finishes, and its sales are the store's.
    const { hub: next, calls: nextCalls } = fakeHub(store, { page: 1 })
    await runCheck(next, NOW + 3_600_000)
    expect(nextCalls.find(c => c.name === 'figures_sales_page')?.args.from).toBe(newest)
    expect((await stored())?.sales).toEqual(oracle(store, 'America/New_York', NOW).sales)
  })

  it('a store that stays rate limited stops at 3 runs, each re-armed at the retry time, with no summary', async () => {
    const limited = (): HubError => ({ code: 'rate_limited', message: 'x', retryAfterMs: 90_000 })
    const { hub } = fakeHub(everyDay(), { fail: { figures_sales_page: limited } })
    const scheduler = new FakeScheduler()
    const { runs } = await runCheck(hub, NOW, scheduler)
    expect(runs).toBe(MAX_RUNS)
    expect(scheduler.scheduled.map(t => t.dueAtMs)).toEqual([NOW + 90_000, NOW + 180_000])
    expect(await stored()).toBeNull()
    expect(await dayRows()).toEqual([])
  })

  it('stored days in two currencies: sales and refunds are null, never one sum', async () => {
    await runCheck(fakeHub(everyDay()).hub, NOW)
    expect((await stored())?.sales).not.toBeNull()
    await db.prepare("UPDATE today_figure_days SET currency = 'EUR' WHERE local_date = ?").bind(addDays(TODAY, -10)).run()
    const { hub, calls } = fakeHub(everyDay())
    await runCheck(hub, NOW + 60_000)
    expect(calls.map(c => c.name)).toEqual(['figures_waiting_page'])
    const got = await stored()
    expect(got?.sales).toBeNull()
    expect(got?.refunds).toBeNull()
    expect(got?.waiting).toEqual({ count: 0, oldestPaidAt: null })
  })

  it('a rate limit re-arms at the hub\'s retry time and carries on from the cursor', async () => {
    const store = everyDay()
    const limited = (n: number): HubError | null => (n === 1 ? { code: 'rate_limited', message: 'x', retryAfterMs: 90_000 } : null)
    const { hub, calls } = fakeHub(store, { page: 5, fail: { figures_sales_page: limited } })
    const scheduler = new FakeScheduler()
    const { runs } = await runCheck(hub, NOW, scheduler)
    expect(runs).toBe(2)
    expect(scheduler.scheduled[0]!.dueAtMs).toBe(NOW + 90_000)
    const after = calls.filter(c => c.name === 'figures_sales_page').map(c => c.args.after ?? null)
    expect(after).toEqual([null, 'o5', 'o5', 'o10'])
    expect((await stored())?.sales).toEqual({ total: { minor: 7000, currency: 'USD' }, previous: { minor: 7000, currency: 'USD' } })
  })

  it('a zone change ignores the old zone\'s rows and reads the days again in the new one', async () => {
    const store = everyDay()
    await runCheck(fakeHub(store).hub, NOW)
    await setZone('Asia/Tokyo')
    const { hub, calls } = fakeHub(store)
    await runCheck(hub, NOW)
    const tokyoToday = intlZone('Asia/Tokyo')(NOW).date
    expect(calls.find(c => c.name === 'figures_sales_page')?.args).toMatchObject({ tz: 'Asia/Tokyo', from: addDays(tokyoToday, -14), to: tokyoToday })
    const rows = await dayRows()
    expect(rows.filter(r => r.local_date >= addDays(tokyoToday, -14)).every(r => r.tz === 'Asia/Tokyo')).toBe(true)
  })

  it('no Shopify on the hub, or the hub paused: nothing is written and nothing re-armed', async () => {
    for (const code of ['not_configured', 'paused'] as const) {
      const { hub } = fakeHub(everyDay(), { fail: { figures_sales_page: () => ({ code, message: 'x' }) } })
      const { runs } = await runCheck(hub, NOW)
      expect(runs, code).toBe(1)
      expect(await dayRows()).toEqual([])
      expect(await stored()).toBeNull()
    }
  })

  it('our own mistakes throw (the scheduler retries and quarantines), never a quiet null: invalid_args, unknown_tool, a broken re-arm payload', async () => {
    const ctx = (hub: unknown) => ({ nowMs: NOW, env: { DB: db, HUB: hub } as unknown as Env, scheduler: new FakeScheduler() })
    for (const code of ['invalid_args', 'unknown_tool'] as const) {
      const { hub } = fakeHub(everyDay(), { fail: { figures_sales_page: () => ({ code, message: 'x' }) } })
      await expect(todayFigures(task({ slotKey: 'k' }), ctx(hub)), code).rejects.toThrow(`figures_sales_page answered ${code}`)
    }
    // A re-arm (it has `run`) whose state doesn't parse doesn't restart as run 1.
    const { hub, calls } = fakeHub(everyDay())
    await expect(todayFigures(task({ slotKey: 'k', run: 2, today: TODAY }), ctx(hub))).rejects.toThrow()
    expect(calls).toEqual([])
    expect(await dayRows()).toEqual([])
  })
})

describe('figures: the older days read again', () => {
  const next = NOW + 86_400_000
  /** One run of the day's check, and what it re-armed. */
  const runOnce = async (hub: unknown, nowMs: number, payload: unknown = { slotKey: 'routine-morning-check|2026-01-02|06:00' }) => {
    const scheduler = new FakeScheduler()
    await todayFigures(task(payload), { nowMs, env: { DB: db, HUB: hub } as unknown as Env, scheduler })
    return scheduler.scheduled
  }
  it('a counted refund stays when its order is too old to be read any more', async () => {
    const old = order(`${addDays(TODAY, -58)}T16:00:00Z`, 9000, { financial: 'REFUNDED', refunds: [{ createdAt: `${addDays(TODAY, -1)}T16:00:00Z`, amount: '90.00' }] })
    await runCheck(fakeHub([old]).hub, NOW)
    expect((await stored())?.refunds?.total.minor).toBe(9000)
    const { hub, calls } = fakeHub([])
    await runCheck(hub, NOW + 3 * 86_400_000)
    expect((await stored())?.refunds?.total.minor).toBe(9000)
    expect(calls.filter(c => c.name === 'figures_refunds_page').map(c => c.args.from)).toEqual([TODAY])
  })
  it.each(['rate_limited', 'paused', 'upstream_unavailable'] as const)('%s while they are read leaves the new day and its summary in place, from the first run', async code => {
    await runCheck(fakeHub(everyDay()).hub, NOW)
    const store = [...everyDay(), order(`${TODAY}T16:00:00Z`, 7000)]
    const { hub } = fakeHub(store, { fail: { figures_sales_page: n => (n === 1 ? { code, message: 'x' } : null) } })
    const again = await runOnce(hub, next)
    expect((await stored())?.sales?.total.minor).toBe(13_000)
    expect((await stored())?.asOf.ms).toBe(next)
    expect((await dayRows()).find(r => r.local_date === TODAY)).toMatchObject({ sales_minor: 7000, refunds_minor: 0 })
    expect(again).toHaveLength(code === 'rate_limited' ? 1 : 0)
  })
  it.each([
    ['read', null, 7000, null], ['refused', 'upstream_unavailable', 9000, '28.6%'], ['rate limited', 'rate_limited', 9000, '28.6%'], ['paused', 'paused', 9000, '28.6%'], ['broken', 'invalid_args', 9000, '28.6%'],
  ] as const)('the picks are dealt from the figures the run ends with: %s', async (_name, code, total, change) => {
    const slotKey = 'routine-morning-check|2026-01-02|06:00'
    await db.batch([db.prepare('DELETE FROM today_picks'),
      db.prepare("INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms) VALUES (?, ?, 'r_1', '[]', '{}', 1)").bind(slotKey, addDays(TODAY, 1))])
    const big = order(`${addDays(TODAY, -2)}T16:00:00Z`, 2000)
    await runCheck(fakeHub([...everyDay(), big]).hub, NOW)
    const { hub } = fakeHub([...everyDay(), order(`${TODAY}T16:00:00Z`, 1000), { ...big, cancelledAt: `${TODAY}T18:00:00Z` }], { fail: { figures_sales_page: n => (n === 1 && code !== null ? { code, message: 'x' } : null) } })
    const run = runOnce(hub, next, { slotKey, repick: { localDate: addDays(TODAY, 1), runId: 'r_1', leads: [], skipAreas: [], readable: ['shopify'], custom: [] } })
    if (code === 'invalid_args') await expect(run).rejects.toThrow(code)
    else await run
    expect((await stored())?.sales).toMatchObject({ total: { minor: total }, previous: { minor: 7000 } })
    const dealt = await db.prepare("SELECT leads_json FROM today_picks WHERE slot_key <> ?").bind(slotKey).first<string>('leads_json')
    expect(dealt === null ? null : (JSON.parse(dealt) as { value: string }[]).map(l => l.value)).toEqual(change === null ? null : [change])
  })
  it('the newest of them come first, and the summary follows them', async () => {
    const each = (n: number) => Array.from({ length: 14 }, (_, d) => Array.from({ length: n }, () => order(`${addDays(TODAY, -1 - d)}T16:00:00Z`, 100))).flat()
    await runCheck(fakeHub(each(20)).hub, NOW)
    // 10 of each day's 20 were cancelled since; a run has pages for some of the days only.
    const [rearmed] = await runOnce(fakeHub(each(10), { page: 1 }).hub, next)
    const minor = (await dayRows()).map(r => r.sales_minor)
    expect([minor[0], minor.at(-3)]).toEqual([2000, 1000])
    const [last] = await runOnce(fakeHub(each(10), { page: 1 }).hub, rearmed!.dueAtMs, rearmed!.payload)
    await runOnce(fakeHub(each(10), { page: 1 }).hub, last!.dueAtMs, last!.payload)
    expect((await stored())?.sales?.total.minor).toBe(6000)
  })
})
