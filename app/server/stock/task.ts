// The `stock-reads` due task: the units each variant sold and its stock, which the low stock card is worked out from
// (plan.ts). It starts when a store check is submitted, so it runs beside the check's turn, and stores as it goes:
//   1. sales: the closed days of D-14..D-1 with no row in this zone, from the earliest of them, oldest order first;
//   2. levels: the stock of every variant those days sold or an open purchase order waits for, read fresh for each check,
//      today noted for each one seen sold out, and today's level kept for the card's chart (day-levels.ts);
//   3. once a day, the older of those days again, newest first: an order cancelled since its day was stored no longer
//      counts. At most AGAIN_PAGES pages a run, since the check's own turn reads the same store meanwhile. The rows stay
//      until new ones replace them, which never happens before every product the new ones name has its stock read.
// A run reads at most RUN_PAGES pages. One it couldn't finish (a big store, or a rate limit) re-arms the task, at most
// MAX_RUNS runs a check. Sales pages come oldest first, so each run stores the days it has fully passed and the next
// check starts after them. Nothing says "done": the check's end finds every day and every level it needs, or says stock
// couldn't be read. A read the hub refuses ends the task (logged); the next check reads again. A throw (a broken answer
// or payload, our own call refused, D1) retries with the scheduler's backoff. Every write is an upsert.
import { z } from 'zod'
import type { CallerScope, HubResult, ReadGateway } from '../../hub/index/contract.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import { withTestShop } from '@test-shop'
import { SOLD_DAYS, plusDays } from '../../shared/reorder.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import { hashId } from '../routines/keys.ts'
import { brandZone } from '../today/result.ts'
import { recordDayLevel, storeKey } from './day-levels.ts'
import { checkDay, soldDays, soldUnits } from './plan.ts'

export const STOCK_TASK = 'stock-reads'
export const RUN_PAGES = 40
export const MAX_RUNS = 3
export const REARM_MS = 60_000
/** Sales pages a run may read of days it reads again, and the days in one such scan. */
const AGAIN_PAGES = 10
const AGAIN_DAYS = 3
/** Variants a level read asks for: the fewer they are, the more locations of each it holds (hub/packs/ecommerce-shopify/documents.ts `LIMITS.stock`). */
const LEVELS_PAGES = [30, 10, 3, 1] as const
const smallerThan = (size: number): number | undefined => LEVELS_PAGES.find(n => n < size)
const JOB = 'stock-reads'

const gid = (n: string) => `gid://shopify/ProductVariant/${n}`

const SalesPage = z.object({
  days: z.array(z.object({ date: z.string(), units: z.array(z.object({ variant: z.string(), n: z.number().int().positive() })) })),
  longOrders: z.array(z.string()), nextCursor: z.string().nullable(),
})
const LevelsPage = z.object({
  currency: z.string(), gone: z.array(z.string()),
  items: z.array(z.object({
    id: z.string(), sku: z.string().nullable(), product: z.string(), variant: z.string(), tracked: z.boolean(), available: z.number().int(), incoming: z.number().int().nullable(),
    // The hub deploys apart from the Worker: one from before these fields, during a rollout or after its rollback, sends neither.
    createdMs: z.number().int().optional(), oversell: z.boolean().optional(),
    vendor: z.string().nullable(), unitCost: z.object({ minor: z.number().int().positive(), currency: z.string() }).nullable(),
  })),
})

const StartSchema = z.object({ slotKey: z.string().min(1), claimedAtMs: z.number().int() })
export type StockStart = z.infer<typeof StartSchema>
/**
 * A sales scan between runs: `[from, to)` is what its cursor belongs to, `next` the first day not stored yet, `sums` the
 * units so far of the days from there, and `open` the orders too long for a page, each read whole on its own.
 */
const ScanSchema = z.object({
  from: z.string(), to: z.string(), after: z.string().nullable(), last: z.boolean(), next: z.string(),
  sums: z.record(z.string(), z.record(z.string(), z.number().int())), open: z.array(z.object({ order: z.string(), after: z.string().nullable() })),
})
const StateSchema = StartSchema.extend({ run: z.number().int().min(1), today: z.string(), tz: z.string(), scan: ScanSchema.nullable() })
export type StockState = z.infer<typeof StateSchema>
type Scan = z.infer<typeof ScanSchema>
const newScan = (from: string, to: string): Scan => ({ from, to, after: null, last: false, next: from, sums: {}, open: [] })

async function firstState(db: D1Database, start: StockStart): Promise<StockState> {
  const tz = await brandZone(db)
  const today = checkDay(tz, start.claimedAtMs)
  const read = new Set((await soldDays(db, tz, today)).map(d => d.local_date))
  const from = Array.from({ length: SOLD_DAYS }, (_, i) => plusDays(today, i - SOLD_DAYS)).find(d => !read.has(d))
  return { ...start, run: 1, today, tz, scan: from === undefined ? null : newScan(from, today) }
}

/** The newest days last read on an earlier day than the check's: a cancellation since then isn't in them. Yesterday's row is never one, so such a scan ends before `today`. */
async function scanAgain(db: D1Database, { tz, today }: StockState): Promise<Scan | null> {
  const old = (await soldDays(db, tz, today)).filter(d => checkDay(tz, d.read_at_ms) < today).map(d => d.local_date).sort()
  return old.length === 0 ? null : newScan(old.at(-AGAIN_DAYS) ?? old[0]!, plusDays(old.at(-1)!, 1))
}

/** Thrown to end a run's reads early; `stopReads` keeps why. */
class Stop {}

const levelUpsert = `INSERT INTO stock_levels (variant_id, gone, sku, title, tracked, available, incoming, vendor, unit_cost_minor, currency, read_at_ms, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (variant_id) DO UPDATE SET gone = excluded.gone, sku = excluded.sku, title = excluded.title, tracked = excluded.tracked, available = excluded.available,
    incoming = excluded.incoming, vendor = excluded.vendor, unit_cost_minor = excluded.unit_cost_minor, currency = excluded.currency, read_at_ms = excluded.read_at_ms, created_ms = COALESCE(excluded.created_ms, stock_levels.created_ms)
  WHERE excluded.read_at_ms >= stock_levels.read_at_ms`

export async function stockReads(task: DueTask, ctx: Pick<TaskContext, 'nowMs' | 'env' | 'scheduler'>): Promise<TaskResult> {
  const db = ctx.env.DB
  const now = ctx.nowMs
  const payload = task.payload
  // A re-arm's payload carries `run`; one that doesn't parse throws (a first run in its place would reset the run cap).
  const state: StockState = typeof payload === 'object' && payload !== null && 'run' in payload ? StateSchema.parse(payload) : await firstState(db, StartSchema.parse(payload))
  const hub = withTestShop(ctx.env.HUB as unknown as Pick<ReadGateway, 'listTools' | 'callTool'>, db, ctx.env as Env & { INHOUSE_TEST_BUILD?: string })
  // `why` a refusal's code; `againMs` when the task may carry on after that long. Kept here, so the catch reads nothing of what it caught.
  const stopped: { why: string | null; againMs: number | null } = { why: null, againMs: null }
  const stopReads = (why: string, againMs: number | null): Stop => { Object.assign(stopped, { why, againMs }); return new Stop() }
  let calls = 0
  let againPages = 0
  const call = async <T>(name: string, args: Record<string, unknown>, parse: z.ZodType<T>): Promise<T> => {
    if (calls >= RUN_PAGES) throw stopReads('pages', REARM_MS)
    const scope: CallerScope = { kind: 'server', job: JOB, requestId: await hashId('sr_', `${state.slotKey}|${state.run}|${calls++}`) }
    const answer = plainAnswer(await hub.callTool(scope, name, args)) as HubResult<{ data: unknown }>
    if (answer.ok) return parse.parse(answer.value.data)
    const { code } = answer.error
    // The task and the hub disagree on a tool or its arguments: our mistake, never a quiet unread.
    if (code === 'invalid_args' || code === 'unknown_tool') throw new Error(`stock-reads: ${name} answered ${code}`)
    throw stopReads(code, code === 'rate_limited' ? Math.max(REARM_MS, answer.error.retryAfterMs ?? 0) : null)
  }

  /** Stores the scan's days before `end`, a day with nothing sold too, and drops them from it. */
  const storeDays = async (scan: Scan, end: string): Promise<void> => {
    const rows: D1PreparedStatement[] = []
    for (; scan.next < end; scan.next = plusDays(scan.next, 1)) {
      const units = Object.fromEntries(Object.entries(scan.sums[scan.next] ?? {}).map(([v, n]) => [gid(v), n]))
      rows.push(db.prepare(
        `INSERT INTO stock_sales_days (local_date, tz, units_json, read_at_ms) VALUES (?, ?, ?, ?)
          ON CONFLICT (local_date) DO UPDATE SET tz = excluded.tz, units_json = excluded.units_json, read_at_ms = excluded.read_at_ms`,
      ).bind(scan.next, state.tz, JSON.stringify(units), now))
      delete scan.sums[scan.next]
    }
    if (rows.length > 0) await db.batch(rows)
  }

  const readingAgain = () => state.scan !== null && state.scan.to < state.today
  const readSales = async (scan: Scan): Promise<void> => {
    const again = readingAgain()
    const range = { tz: state.tz, from: scan.from, to: scan.to }
    const add = (days: z.infer<typeof SalesPage>['days']) => {
      for (const { date, units } of days) {
        if (date < scan.next || date >= scan.to) throw new Error(`stock-reads: the hub returned ${date} outside ${scan.next}..${scan.to}`)
        const day = (scan.sums[date] ??= {})
        for (const u of units) day[u.variant] = (day[u.variant] ?? 0) + u.n
      }
    }
    // A long order is read before the next page, so a day is whole once the pages have passed it.
    while (scan.open.length > 0 || !scan.last) {
      if (again && againPages++ >= AGAIN_PAGES) throw stopReads('pages', REARM_MS)
      const long = scan.open[0]
      const page = await call('stock_sales_page', { ...range, ...(long === undefined ? {} : { order: long.order }), ...((long ?? scan).after === null ? {} : { after: (long ?? scan).after }) }, SalesPage)
      add(page.days)
      if (long === undefined) {
        scan.after = page.nextCursor
        scan.last = page.nextCursor === null
        scan.open.push(...page.longOrders.map(order => ({ order, after: null })))
      } else if (page.nextCursor === null) scan.open.shift()
      else long.after = page.nextCursor
    }
    if (again) await readLevels(named(scan, scan.to))
    await storeDays(scan, scan.to)
    state.scan = null
  }
  /** The variants the scan's days before `end` name. */
  const named = (scan: Scan, end: string): string[] => [...new Set(Object.entries(scan.sums).filter(([d]) => d < end).flatMap(([, units]) => Object.keys(units).map(gid)))]
  const freshLevels = async () => new Set((await db.prepare('SELECT variant_id FROM stock_levels WHERE read_at_ms >= ?').bind(state.claimedAtMs).all<{ variant_id: string }>()).results.map(r => r.variant_id))

  /** Reads the stock of every variant wanted that this check hasn't read: those sold or on order, and `also`. */
  const readLevels = async (also: readonly string[] = []): Promise<void> => {
    const ordered = await db.prepare('SELECT l.variant_id FROM purchase_order_lines l JOIN purchase_orders o ON o.number = l.order_number WHERE o.closed_at_ms IS NULL').all<{ variant_id: string }>()
    const wanted = new Set([...soldUnits(await soldDays(db, state.tz, state.today)).keys(), ...ordered.results.map(r => r.variant_id), ...also])
    const fresh = await freshLevels()
    const shop = await storeKey(db)
    let todo = [...wanted].filter(v => !fresh.has(v)).sort()
    let size: number = LEVELS_PAGES[0]
    // Variants at more locations than their page read: read once the rest are, in smaller pages that hold more of each.
    let wide: string[] = []
    while (todo.length > 0) {
      const ids = todo.splice(0, size)
      const over: string[] = []
      const page = await call('stock_levels_page', { ids }, LevelsPage)
      const rows = page.gone.map(id => db.prepare(levelUpsert).bind(id, 1, null, '', 0, 0, 0, null, null, page.currency, now, null))
      for (const v of page.items) {
        if (v.incoming === null) {
          over.push(v.id)
          continue
        }
        const title = v.variant === 'Default Title' ? v.product : `${v.product}, ${v.variant}`
        rows.push(db.prepare(levelUpsert).bind(v.id, 0, v.sku, title, v.tracked ? 1 : 0, v.available, v.incoming, v.vendor, v.unitCost?.minor ?? null, page.currency, now, v.createdMs ?? null))
        if (v.tracked && shop !== null) rows.push(recordDayLevel(db, { shop, variantId: v.id, date: checkDay(state.tz, now), available: v.available, readAtMs: now }))
        // Kept a day at a time, since a later day can't tell. One that sells at zero stock is never kept from selling.
        if (v.tracked && v.oversell === false && v.available <= 0) rows.push(db.prepare("INSERT OR IGNORE INTO stock_out_days (day_key, variant_id, local_date, read_at_ms) VALUES (?1 || ' ' || ?2, ?1, ?2, ?3)").bind(v.id, checkDay(state.tz, now), now))
      }
      if (rows.length > 0) await db.batch(rows)
      if (over.length < ids.length) wide.push(...over)
      else {
        // None of the page fitted, so neither would the next ones: a store that keeps most products at many locations.
        const smaller = smallerThan(ids.length)
        if (smaller === undefined) throw stopReads('locations', null)
        size = smaller
        todo.unshift(...ids)
      }
      if (todo.length === 0 && wide.length > 0) {
        size = smallerThan(size) ?? 1
        todo = wide
        wide = []
      }
    }
  }

  try {
    do {
      if (state.scan !== null) await readSales(state.scan)
      await readLevels()
      state.scan = await scanAgain(db, state)
    } while (state.scan !== null)
  } catch (e) {
    if (!(e instanceof Stop)) throw e
  }
  if (stopped.why === null) return { done: true }
  const { why, againMs } = stopped
  // Every day before the newest one counted is whole, but never while an order of one is still open.
  const newest = state.scan === null ? undefined : Object.keys(state.scan.sums).sort().at(-1)
  if (state.scan !== null && state.scan.open.length === 0 && newest !== undefined) {
    const variants = readingAgain() ? named(state.scan, newest) : []
    if (why === 'pages' && variants.length > 0) {
      try {
        await readLevels(variants)
      } catch (e) {
        if (!(e instanceof Stop)) throw e
      }
    }
    // A day read again that names a product with no stock read would leave the check with no plan at all: the old row stays.
    const fresh = await freshLevels()
    if (variants.every(v => fresh.has(v))) await storeDays(state.scan, newest)
  }
  if (againMs !== null && state.run < MAX_RUNS) {
    console.log({ event: 'stock_reads_rearmed', run: state.run, why })
    ctx.scheduler.schedule({ id: task.id, kind: STOCK_TASK, dueAtMs: now + againMs, payload: { ...state, run: state.run + 1 } satisfies StockState }, task)
    return { done: true }
  }
  // A brand with no store has nothing to read.
  if (why !== 'not_configured') console.error({ event: 'stock_reads_unfinished', why, again: readingAgain() })
  return { done: true }
}
