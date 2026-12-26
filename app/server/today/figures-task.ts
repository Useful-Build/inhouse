// The `today-figures` due task (Today build 2, PR 3; plan section 2, "Compute and storage"). `routine-end` schedules it
// after each store check while Shopify is connected, whatever the turn's outcome. It reads the store's figures through
// the hub's three server-only tools (PR 2), stores the closed days and writes the summary Today serves:
//   1. sales: the closed days in D-14..D-1 with no sales read in this zone, from the earliest of them to D;
//   2. refunds: the same for refunds;
//   3. waiting: read at every check;
//   4. once a day, the older days of 1 again, newest first: an order cancelled since its day was stored counts no more. It
//      starts once the check's own days and summary are written, so nothing it meets can hold them up, and the rows stay
//      until new ones replace them. The picks are dealt after that run's part of it, however it ended. Stored refunds are never read again: an order past Shopify's 60 days answers no
//      longer, and its refund would read as none.
// A run reads at most RUN_PAGES pages. A scan it couldn't finish (a big store, or a rate limit) re-arms the task with
// its cursor and sums in the payload, after REARM_MS or the hub's retry time, at most MAX_RUNS runs a check; what is
// still unread then is null for this check. Sales pages come oldest first, so every run stores the sales days it has
// fully passed, and the next check starts after them: a store too big for one check fills over several. A figure the
// hub refuses (credentials rejected, upstream down) is null for this check and logged; the next check reads it again. A
// hub with no Shopify (`not_configured`) or paused (`paused`) ends the task with nothing written. A throw (a broken
// answer or payload, our own call refused as `invalid_args` or `unknown_tool`, D1) retries the task with the
// scheduler's backoff, payload kept.
// Every write is an idempotent upsert keyed by date, so a retried or doubled run writes nothing twice. Once the summary
// is stored, a check that had no summary to give its sales change from has its picks dealt again with it (`repick`).
import { z } from 'zod'
import type { CallerScope, HubResult, ReadGateway } from '../../hub/index/contract.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import { withTestShop } from '@test-shop'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import { hashId } from '../routines/keys.ts'
import { intlZone } from '../routines/slots.ts'
import { addDays, addPage, newScan, scanDays, staleRange, summarise, unreadDays, windowDays } from './figures.ts'
import type { DayRange, DayResult, DayRow, Figure, PageDays, Scan, WaitingRead } from './figures.ts'
import { brandCurrency, brandZone, salesChangeLead, withSalesLead } from './result.ts'
import { LEADS_MAX, MorningCheckLeadSchema } from '../../shared/contract/today.ts'
import { AREAS } from '../../shared/contract/today-kinds.ts'
import { dayPicks } from '../../shared/day-picks.ts'
import { salesDealInsert } from './picks.ts'
import { MORNING_CHECK_ROUTINE } from './ids.ts'

export const FIGURES_TASK = 'today-figures'
/** Pages one run may read across the three scans: 40 sales pages are 10,000 orders. */
export const RUN_PAGES = 40
/** Runs one check may take: the first and two re-arms. */
export const MAX_RUNS = 3
export const REARM_MS = 60_000
/** Days of sales read again in one scan. */
const AGAIN_DAYS = 4
const JOB = 'today-figures'

type Hub = Pick<ReadGateway, 'callTool'>
export type FiguresContext = Pick<TaskContext, 'nowMs' | 'env' | 'scheduler'>

/** A figure's progress through a check: not begun, reading (the scan so far), read, or left unread with why. */
type Progress<S, R> = { s: 'todo' } | { s: 'reading'; scan: S } | { s: 'read'; result: R } | { s: 'unread'; why: string }
interface WaitScan { after: string | null; count: number; oldestMs: number | null }

/**
 * What a check dealt its picks from, sent when the sales change could stand beside it but had no figures yet: the
 * slot's date, its run, and `dayPicks`' inputs as the check gave them. Also kept on the check's slot, so an end that
 * replaces the figures task without them still re-picks.
 */
const RepickSchema = z.object({
  localDate: z.string(), runId: z.string().min(1), leads: z.array(MorningCheckLeadSchema).max(LEADS_MAX), skipAreas: z.array(z.enum(AREAS)), readable: z.array(z.string()),
  custom: z.array(z.object({ tool: z.string(), name: z.string(), about: z.string() })),
})
export type FiguresRepick = z.infer<typeof RepickSchema>

/** The task's payload: `routine-end` sends `{ slotKey, repick? }`; a re-arm carries the whole state. */
export interface FiguresState {
  slotKey: string
  repick?: FiguresRepick
  run: number
  /** D and the zone at the check's first run, kept across its re-arms so they read one window. */
  today: string
  tz: string
  sales: Progress<Scan, null>
  refunds: Progress<Scan, null>
  waiting: Progress<WaitScan, WaitingRead>
  /** The older days of sales still to read again, set at the check's first run, and the scan of the newest of them under way. */
  again?: DayRange | null
  older?: Scan | null
}

const zInstant = z.object({ iso: z.string(), ms: z.number().int() })
const zMinor = z.number().int().nullable()
const SalesPage = z.object({ days: z.array(z.object({ date: z.string(), minor: zMinor, orders: z.number().int().nonnegative() })), currency: z.string().nullable(), mixedCurrency: z.boolean(), nextCursor: z.string().nullable() })
const RefundsPage = z.object({
  days: z.array(z.object({ date: z.string(), minor: zMinor, refunds: z.number().int().nonnegative() })), currency: z.string().nullable(), mixedCurrency: z.boolean(), ordersOverRefundCap: z.number().int().nonnegative(),
  overCapFrom: zInstant.nullable(), undatedRefunds: z.number().int().nonnegative(), nextCursor: z.string().nullable(),
})
const WaitingPage = z.object({ count: z.number().int().nonnegative(), oldest: zInstant.nullable(), nextCursor: z.string().nullable() })

const zProgress = <S extends z.ZodType, R extends z.ZodType>(scan: S, result: R) => z.discriminatedUnion('s', [
  z.object({ s: z.literal('todo') }), z.object({ s: z.literal('reading'), scan }), z.object({ s: z.literal('read'), result }), z.object({ s: z.literal('unread'), why: z.string() }),
])
const zScan = z.object({
  from: z.string(), to: z.string(), after: z.string().nullable(), sums: z.record(z.string(), z.tuple([z.number().int(), z.number().int()])),
  currencies: z.array(z.string()), mixed: z.boolean(), overCapFromMs: z.number().int().nullable(), undated: z.number().int(),
})
const StateSchema = z.object({
  slotKey: z.string().min(1), repick: RepickSchema.optional(), run: z.number().int().min(1), today: z.string(), tz: z.string(),
  sales: zProgress(zScan, z.null()), refunds: zProgress(zScan, z.null()),
  waiting: zProgress(z.object({ after: z.string().nullable(), count: z.number().int(), oldestMs: z.number().int().nullable() }), z.object({ count: z.number().int(), oldestMs: z.number().int().nullable() })),
  again: z.object({ from: z.string(), to: z.string() }).nullable().optional(), older: zScan.nullable().optional(),
})
const Start = z.object({ slotKey: z.string().min(1), repick: RepickSchema.optional() })

type StopKind = 'rate_limited' | 'not_configured' | 'paused'
/** Ends a run's reads: the hub is rate limited (re-arm after `retryAfterMs`), has no Shopify or is paused. */
class Stop {
  readonly kind: StopKind
  readonly retryAfterMs: number
  constructor(kind: StopKind, retryAfterMs: number) {
    this.kind = kind
    this.retryAfterMs = retryAfterMs
  }
}

/** The upsert of one figure's day: the other figure's sums stay when the row is this zone's and go when it isn't. */
function dayUpsert(db: D1Database, figure: Figure, tz: string, d: DayResult, nowMs: number): D1PreparedStatement {
  const [mine, other] = figure === 'sales' ? [['sales_minor', 'sales_orders'], ['refunds_minor', 'refunds_count']] : [['refunds_minor', 'refunds_count'], ['sales_minor', 'sales_orders']]
  return db.prepare(
    `INSERT INTO today_figure_days (local_date, tz, currency, ${mine[0]}, ${mine[1]}, read_at_ms) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (local_date) DO UPDATE SET
        currency = CASE WHEN today_figure_days.tz = excluded.tz THEN COALESCE(excluded.currency, today_figure_days.currency) ELSE excluded.currency END,
        ${other[0]} = CASE WHEN today_figure_days.tz = excluded.tz THEN today_figure_days.${other[0]} END,
        ${other[1]} = CASE WHEN today_figure_days.tz = excluded.tz THEN today_figure_days.${other[1]} END,
        ${mine[0]} = excluded.${mine[0]}, ${mine[1]} = excluded.${mine[1]}, tz = excluded.tz, read_at_ms = excluded.read_at_ms`,
  ).bind(d.date, tz, d.currency, d.minor, d.count, nowMs)
}

const ROW_COLUMNS = 'local_date, tz, currency, sales_minor, sales_orders, refunds_minor, refunds_count, read_at_ms'
const readRows = async (db: D1Database, today: string): Promise<DayRow[]> => {
  const days = windowDays(today)
  return (await db.prepare(`SELECT ${ROW_COLUMNS} FROM today_figure_days WHERE local_date >= ? AND local_date <= ?`).bind(days[0], days[days.length - 1]).all<DayRow>()).results
}

async function firstState(db: D1Database, start: z.infer<typeof Start>, nowMs: number): Promise<FiguresState> {
  const tz = await brandZone(db)
  const dayOf = (ms: number) => intlZone(tz)(ms).date
  const today = dayOf(nowMs)
  const rows = await readRows(db, today)
  return { ...start, run: 1, today, tz, sales: { s: 'todo' }, refunds: { s: 'todo' }, waiting: { s: 'todo' }, again: staleRange(today, rows, tz, dayOf) }
}

/**
 * The check's picks dealt again with the sales change the summary just stored gives, when it gives one: stored once
 * beside the check's own row (`salesDealInsert`), so a re-run or a later delivery writes nothing more.
 */
async function repickWithSales(db: D1Database, slotKey: string, r: FiguresRepick, nowMs: number): Promise<void> {
  const sales = await salesChangeLead(db, r.localDate)
  if (sales === null) return
  const leads = withSalesLead(r.leads, sales)
  const picks = dayPicks({ leads, skipAreas: r.skipAreas, readable: r.readable, custom: r.custom, fromRun: slotKey })
  // The check dealt picks from these same tools, so there are some.
  if (picks === null) throw new Error('today-figures: the check\'s picks dealt none again')
  await salesDealInsert(db, slotKey, r.runId, leads, picks, nowMs).run()
}

/**
 * The re-pick a check stored on its slot when it ended (routines/end.ts `figuresRepick`), for when the figures task
 * was scheduled by an end with none of its own: a failed turn, or a re-delivered end. Only the day's newest valid run
 * counts, so an older check's stored inputs never replace a newer check's picks.
 */
async function storedRepick(db: D1Database, slotKey: string, today: string): Promise<{ slotKey: string; repick: FiguresRepick } | null> {
  const slot = await db.prepare('SELECT local_date FROM routine_slots WHERE slot_key = ?').bind(slotKey).first<{ local_date: string }>()
  const row = await db.prepare(
    `SELECT slot_key, submit_json FROM routine_slots
      WHERE routine_id = ? AND local_date = ? AND state = 'ended' AND (failure IS NULL OR failure = 'incomplete')
      ORDER BY claimed_at_ms DESC, ended_at_ms DESC, slot_key DESC LIMIT 1`,
  ).bind(MORNING_CHECK_ROUTINE, slot?.local_date ?? today).first<{ slot_key: string; submit_json: string }>()
  if (row === null) return null
  const stored = (JSON.parse(row.submit_json) as { figuresRepick?: unknown }).figuresRepick
  if (stored === undefined) return null
  const repick = RepickSchema.safeParse(stored)
  // A newer version may have stored a kind or an area this one doesn't know, before a rollback: the figures matter more.
  if (!repick.success) {
    console.error({ event: 'today_figures_repick_unreadable', slotKey: row.slot_key })
    return null
  }
  return { slotKey: row.slot_key, repick: repick.data }
}

export async function todayFigures(task: DueTask, ctx: FiguresContext): Promise<TaskResult> {
  const db = ctx.env.DB
  const now = ctx.nowMs
  // A re-arm's payload carries `run`; one that doesn't parse throws (falling back to a first run would reset the run cap).
  const payload = task.payload
  const state: FiguresState = typeof payload === 'object' && payload !== null && 'run' in payload ? StateSchema.parse(payload) : await firstState(db, Start.parse(payload), now)
  const hub: Hub = withTestShop(ctx.env.HUB as unknown as Pick<ReadGateway, 'listTools' | 'callTool'>, db, ctx.env as Env & { INHOUSE_TEST_BUILD?: string })
  const localDate = (ms: number) => intlZone(state.tz)(ms).date
  let budget = RUN_PAGES
  let calls = 0
  // Set before it's thrown, so the catch below needs only the type test (build-support/no-raw-error-text.test.ts).
  let stop = null as Stop | null
  const call = async <T>(name: string, args: Record<string, unknown>, parse: z.ZodType<T>, figure: string): Promise<T | { failed: string }> => {
    budget--
    const scope: CallerScope = { kind: 'server', job: JOB, requestId: await hashId('tf_', `${state.slotKey}|${state.run}|${calls++}`) }
    const answer = plainAnswer(await hub.callTool(scope, name, args)) as HubResult<{ data: unknown }>
    if (answer.ok) return parse.parse(answer.value.data)
    const code = answer.error.code
    if (code === 'rate_limited') throw (stop = new Stop('rate_limited', Math.max(REARM_MS, answer.error.retryAfterMs ?? 0)))
    if (code === 'not_configured' || code === 'paused') throw (stop = new Stop(code, 0))
    // The task and the hub disagree on a tool or its arguments: our mistake, not the store's refusal, so not a quiet null.
    if (code === 'invalid_args' || code === 'unknown_tool') throw new Error(`today-figures: ${name} answered ${code}`)
    console.error({ event: 'today_figures_read_failed', figure, code })
    return { failed: code }
  }

  const rows = await readRows(db, state.today)
  const writes: D1PreparedStatement[] = []

  const readPage = async (figure: Figure, scan: Scan): Promise<(PageDays & { nextCursor: string | null }) | { failed: string }> => {
    const args = { tz: state.tz, from: scan.from, to: scan.to, ...(scan.after === null ? {} : { after: scan.after }) }
    if (figure === 'sales') {
      const r = await call('figures_sales_page', args, SalesPage, figure)
      return 'failed' in r ? r : { days: r.days.map(d => ({ date: d.date, minor: d.minor, count: d.orders })), currency: r.currency, mixedCurrency: r.mixedCurrency, nextCursor: r.nextCursor }
    }
    const r = await call('figures_refunds_page', args, RefundsPage, figure)
    return 'failed' in r ? r : {
      days: r.days.map(d => ({ date: d.date, minor: d.minor, count: d.refunds })), currency: r.currency, mixedCurrency: r.mixedCurrency,
      overCapFromMs: r.overCapFrom?.ms ?? null, undatedRefunds: r.undatedRefunds, nextCursor: r.nextCursor,
    }
  }

  /** Runs a figure's day scan until it's read, refused or out of budget. */
  const scanFigure = async (figure: Figure): Promise<void> => {
    let p = state[figure]
    if (p.s === 'todo') {
      const unread = unreadDays(state.today, rows, state.tz, figure)
      p = state[figure] = unread.length === 0 ? { s: 'read', result: null } : { s: 'reading', scan: newScan(unread[0]!, state.today) }
    }
    while (p.s === 'reading' && budget > 0) {
      const scan: Scan = p.scan
      const page = await readPage(figure, scan)
      if ('failed' in page) { p = { s: 'unread', why: page.failed }; break }
      const next = addPage(scan, page, page.nextCursor)
      if (page.nextCursor !== null) { p = state[figure] = { s: 'reading', scan: next }; continue }
      const days = scanDays(next, localDate)
      if (next.mixed) console.error({ event: 'today_figures_mixed_currency', figure })
      if (next.undated > 0 || next.overCapFromMs !== null) console.error({ event: 'today_figures_refunds_short', undated: next.undated, overCap: next.overCapFromMs !== null })
      for (const d of days) writes.push(dayUpsert(db, figure, state.tz, d, now))
      p = { s: 'read', result: null }
    }
    state[figure] = p
  }

  const scanWaiting = async (): Promise<void> => {
    let p = state.waiting
    if (p.s === 'todo') p = state.waiting = { s: 'reading', scan: { after: null, count: 0, oldestMs: null } }
    while (p.s === 'reading' && budget > 0) {
      const w: WaitScan = p.scan
      const r = await call('figures_waiting_page', w.after === null ? {} : { after: w.after }, WaitingPage, 'waiting')
      if ('failed' in r) { p = { s: 'unread', why: r.failed }; break }
      const count = w.count + r.count
      const oldest = r.oldest?.ms ?? null
      const oldestMs = oldest === null ? w.oldestMs : w.oldestMs === null ? oldest : Math.min(w.oldestMs, oldest)
      p = state.waiting = r.nextCursor === null ? { s: 'read', result: { count, oldestMs } } : { s: 'reading', scan: { after: r.nextCursor, count, oldestMs } }
    }
    state.waiting = p
  }

  /** Reads the older days of sales again, the newest first, until none is left, a read is refused or the run's pages are. */
  const readAgain = async (): Promise<void> => {
    while (budget > 0 && (state.older || state.again)) {
      if (!state.older) {
        const { from, to } = state.again!
        const start = [from, addDays(to, -AGAIN_DAYS)].sort().at(-1)!
        state.older = newScan(start, to)
        state.again = start === from ? null : { from, to: start }
      }
      const page = await readPage('sales', state.older)
      if ('failed' in page) { state.older = state.again = null; return }
      const next = addPage(state.older, page, page.nextCursor)
      state.older = page.nextCursor === null ? null : next
      if (page.nextCursor === null) for (const d of scanDays(next, localDate)) writes.push(dayUpsert(db, 'sales', state.tz, d, now))
    }
  }
  /**
   * Stores what the run read. Sales pages come oldest first (the hub's `sortKey: PROCESSED_AT`), so every day of an
   * unfinished scan before the newest one counted is whole: stored too, so the next check starts at the first day still
   * unread. A re-armed scan that finishes rewrites the same values. (Refunds come in order id order, so a refunds scan
   * stores nothing until it ends.)
   */
  const store = async (scan: Scan | null): Promise<void> => {
    if (scan !== null && !scan.mixed) {
      const newest = Object.keys(scan.sums).sort().at(-1)
      if (newest !== undefined && newest > scan.from) for (const d of scanDays({ ...scan, to: newest }, localDate)) writes.push(dayUpsert(db, 'sales', state.tz, d, now))
    }
    if (writes.length > 0) await db.batch(writes.splice(0))
  }
  const rearm = (open: readonly string[]): void => {
    // A big store or a rate limit: the next run carries on from the cursors after a minute (or the hub's retry time).
    const dueAtMs = now + (stop?.retryAfterMs ?? REARM_MS)
    console.log({ event: 'today_figures_rearmed', run: state.run, why: stop?.kind ?? 'pages', open })
    ctx.scheduler.schedule({ id: task.id, kind: FIGURES_TASK, dueAtMs, payload: { ...state, run: state.run + 1 } }, task)
  }
  /** Writes the summary from the stored days; false when there is nothing to say. */
  const writeSummary = async (): Promise<boolean> => {
    const summary = summarise({
      today: state.today, tz: state.tz, rows: await readRows(db, state.today), nowMs: now, fallbackCurrency: await brandCurrency(db),
      waiting: state.waiting.s === 'read' ? state.waiting.result : null,
    })
    if (summary === null) return false
    await db.prepare(
      `INSERT INTO today_summaries (local_date, as_of_ms, summary_json) VALUES (?, ?, ?)
        ON CONFLICT (local_date) DO UPDATE SET as_of_ms = excluded.as_of_ms, summary_json = excluded.summary_json WHERE excluded.as_of_ms >= today_summaries.as_of_ms`,
    ).bind(state.today, now, JSON.stringify(summary)).run()
    return true
  }
  const openFigures = () => (['sales', 'refunds', 'waiting'] as const).filter(f => state[f].s === 'todo' || state[f].s === 'reading')
  /** A read the hub ended for good: no Shopify on it any more, or it is paused. Nothing more to read or write for this check. */
  const notConnected = (): boolean => {
    if (stop?.kind !== 'not_configured' && stop?.kind !== 'paused') return false
    console.error({ event: 'today_figures_not_connected', why: stop.kind })
    return true
  }

  // A run re-armed only to read older days again has the check's own figures written already.
  const own = openFigures().length > 0
  if (own) {
    try {
      await scanFigure('sales')
      await scanFigure('refunds')
      await scanWaiting()
    } catch (e) {
      if (!(e instanceof Stop)) throw e
    }
    if (notConnected()) return { done: true }
    await store(state.sales.s === 'reading' ? state.sales.scan : null)
    const open = openFigures()
    if (open.length > 0 && state.run < MAX_RUNS) {
      rearm(open)
      return { done: true }
    }
    for (const f of open) {
      console.error({ event: 'today_figures_unfinished', figure: f, why: stop?.kind ?? 'pages' })
      state[f] = { s: 'unread', why: stop?.kind ?? 'pages' }
    }
    if (!(await writeSummary())) {
      console.error({ event: 'today_figures_none' })
      return { done: true }
    }
  }

  // Picks are dealt once, in the run that wrote the check's own summary, and last: this run may still change its sales.
  const deal = async (): Promise<void> => {
    if (!own) return
    const pending = state.repick === undefined ? await storedRepick(db, state.slotKey, state.today) : { slotKey: state.slotKey, repick: state.repick }
    if (pending !== null) await repickWithSales(db, pending.slotKey, pending.repick, now)
  }
  if (own && (stop !== null || state.sales.s !== 'read')) {
    await deal()
    return { done: true }
  }
  try {
    await readAgain()
  } catch (e) {
    if (!(e instanceof Stop)) {
      // A retry may meet the same broken answer, so the picks come from what is stored before it's thrown on.
      await deal()
      throw e
    }
  }
  if (notConnected()) {
    await deal()
    return { done: true }
  }
  await store(state.older ?? null)
  await writeSummary()
  await deal()
  if (state.older || state.again) {
    if (state.run < MAX_RUNS) rearm(['sales again'])
    else console.log({ event: 'today_figures_not_all_read_again', why: stop?.kind ?? 'pages' })
  }
  return { done: true }
}
