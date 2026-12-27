// The store check's shared Today helpers (p4-w3.md section 3). The handler itself is check.ts; the store reads the
// brand's currency and the item upsert from here.
import { KIND_KEYS, LEADS_MAX, PROBLEM_KINDS, TodaySummaryReadSchema } from '../../shared/contract/today.ts'
import type { MorningCheckLead, ProblemKey, TodayItem } from '../../shared/contract/today.ts'
import { LEAD_VALUE, SEVERITIES, unitOf } from '../../shared/contract/today-kinds.ts'
import { currencyDigits } from '../../shared/currency-digits.ts'
import type { EndSlot } from '../routines/results.ts'
import { intlZone } from '../routines/slots.ts'
import { DEFAULT_TZ } from '../usage/month.ts'
import { clockWords } from './view.ts'

/** The brand's currency as an ISO code: `s:currency` holds a label such as `USD ($)`; unset is the default, USD. */
export async function brandCurrency(db: D1Database): Promise<string> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 's:currency'").first<{ value_json: string }>()
  const value: unknown = row ? JSON.parse(row.value_json) : null
  return typeof value === 'string' && /^[A-Z]{3}\b/.test(value) ? value.slice(0, 3) : 'USD'
}

/** The brand's zone (`g:tz`; unset or reset is the default). A value this runtime doesn't know throws: Today never guesses a day. */
export async function brandZone(db: D1Database): Promise<string> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 'g:tz'").first<{ value_json: string }>()
  const value: unknown = row ? JSON.parse(row.value_json) : null
  const tz = typeof value === 'string' ? value : DEFAULT_TZ
  intlZone(tz) // throws RangeError for a zone the runtime doesn't know
  return tz
}

const [AMBER, RED] = SEVERITIES

/**
 * One item's idempotent upsert: an older slot never overwrites a newer one's row (both ordered by (local_date,
 * claimed_at_ms)). `first_slot_key` and `created_at_ms` are the first insert's: a later run updates the card, not when it
 * was first found (Today build 2, dedupe rule 2). A card a later run finds red after the stored row was amber (or was
 * already marked) is marked `escalated`, read from the row it replaces: no other table holds a card's history. `redAtMs`,
 * when it turned red, goes with it, and both stay while it's red. A new product or record joining an already-red card
 * refreshes `redAtMs` without setting `escalated`, so a card set aside before the join comes back without reading as
 * moved up.
 * `found_claimed_at_ms` is this run's claim: it found the kind.
 */
const HAS_NEW_ENTRY = `CASE WHEN json_type(excluded.item_json, '$.reorder.lines') = 'array' THEN
    EXISTS (
      SELECT 1 FROM json_each(excluded.item_json, '$.reorder.lines') n
      WHERE NOT EXISTS (
        SELECT 1 FROM json_each(today_items.item_json, '$.reorder.lines') o
        WHERE json_extract(o.value, '$.variantId') = json_extract(n.value, '$.variantId')
      )
    )
  ELSE
    EXISTS (
      SELECT 1 FROM json_each(excluded.item_json, '$.sources') n
      WHERE trim(ltrim(trim(COALESCE(json_extract(n.value, '$.n'), '')), '#')) <> ''
        AND NOT EXISTS (
          SELECT 1 FROM json_each(today_items.item_json, '$.sources') o
          WHERE lower(trim(ltrim(trim(COALESCE(json_extract(o.value, '$.n'), '')), '#')))
              = lower(trim(ltrim(trim(COALESCE(json_extract(n.value, '$.n'), '')), '#')))
        )
    )
  END`

export const itemUpsert = (db: D1Database, slot: Pick<EndSlot, 'slot_key' | 'local_date' | 'claimed_at_ms'>, runId: string, item: TodayItem, nowMs: number): D1PreparedStatement =>
  db.prepare(
    `INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms, first_slot_key, found_claimed_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?4, ?5)
      ON CONFLICT (id) DO UPDATE SET slot_key = excluded.slot_key, claimed_at_ms = excluded.claimed_at_ms, run_id = excluded.run_id, found_claimed_at_ms = excluded.found_claimed_at_ms,
        item_json = CASE WHEN json_extract(excluded.item_json, '$.sev') <> ?9 THEN excluded.item_json
          WHEN json_extract(today_items.item_json, '$.sev') = ?10 THEN json_set(excluded.item_json, '$.escalated', json('true'), '$.redAtMs', ?8)
          WHEN ${HAS_NEW_ENTRY} THEN json_patch(excluded.item_json, json_object('escalated', today_items.item_json -> '$.escalated', 'redAtMs', ?8))
          ELSE json_patch(excluded.item_json, json_object('escalated', today_items.item_json -> '$.escalated', 'redAtMs', today_items.item_json -> '$.redAtMs')) END
      WHERE excluded.local_date = today_items.local_date AND excluded.claimed_at_ms > today_items.claimed_at_ms`,
  ).bind(item.id, item.key, slot.local_date, slot.slot_key, slot.claimed_at_ms, runId, JSON.stringify(item), nowMs, RED, AMBER)

/** A run Today may show: ended clean, or ended `incomplete` (the same rule as view.ts `valid`). */
export const VALID_SLOT = "state = 'ended' AND (failure IS NULL OR failure = 'incomplete')"

/** The kinds read from any of these gaps' units (`PROBLEM_KINDS[k].reads`); a gap that names no unit names no kind. */
export function kindsReadFrom(gaps: readonly string[]): ProblemKey[] {
  const units = new Set(gaps.map(unitOf))
  return KIND_KEYS.filter(k => PROBLEM_KINDS[k].reads.some(u => units.has(u)))
}

/** How many days back a run's cards are still kept from: past a week between two valid checks, an old find says too little. */
const KEPT_DAYS = 7

/**
 * Dedupe rule 4: an incomplete run keeps the earlier cards it couldn't re-read, and any run keeps the earlier cards of
 * the kinds it found past the cap (`more`, which still hold). The previous valid run (the newest slot claimed before
 * this one, of this local date or the `KEPT_DAYS` before it, so days with no check or only failed ones lose nothing) hands its items of the kinds read from `gaps` (any `(tool, area)`
 * unit, so a run that read one tool keeps every other tool's cards when it names their units) and of `more` to this slot, so
 * Today, which shows one run's items, still lists them. Runs after the item upserts in the same batch: a card this run
 * found itself is already this slot's and isn't touched. The rows keep their run and text (what found them). A kind of
 * `more` was found by this run too, so its `found_claimed_at_ms` moves; one it couldn't read wasn't, and keeps its own.
 * A card from another day has an id of its own, so one this run found again itself is left behind, and so is one a fix
 * closed since it was found: Today shows that fix's result for a day only, and the card would come back after it.
 * Accepted: when runs overlap (a Run now beside a scheduled check), a run claimed earlier that ends later never moves a
 * newer run's cards, so a card carried onto the newer run stays until the next check, even if the late run read that
 * area and didn't find it.
 */
export function carryForward(db: D1Database, slot: Pick<EndSlot, 'slot_key' | 'routine_id' | 'local_date' | 'claimed_at_ms'>, gaps: readonly string[], more: readonly ProblemKey[] = []): D1PreparedStatement | null {
  const kinds = [...new Set([...kindsReadFrom(gaps), ...more])]
  if (kinds.length === 0) return null
  return db.prepare(
    `UPDATE today_items SET slot_key = ?1, claimed_at_ms = ?2, found_claimed_at_ms = CASE WHEN key IN (SELECT value FROM json_each(?3)) THEN ?2 ELSE found_claimed_at_ms END
      WHERE key IN (SELECT value FROM json_each(?4)) AND slot_key = (
          SELECT slot_key FROM routine_slots WHERE routine_id = ?5 AND local_date BETWEEN ?7 AND ?6 AND ${VALID_SLOT} AND claimed_at_ms < ?2
            ORDER BY claimed_at_ms DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM today_items n WHERE n.slot_key = ?1 AND n.key = today_items.key)
        AND (local_date = ?6 OR key IN (SELECT value FROM json_each(?3)) OR NOT EXISTS (
          SELECT 1 FROM today_fixes f WHERE f.kind = today_items.key AND f.line IS NOT NULL AND f.closed_at_ms > COALESCE(today_items.found_claimed_at_ms, today_items.claimed_at_ms)))`,
  ).bind(slot.slot_key, slot.claimed_at_ms, JSON.stringify(more), JSON.stringify(kinds), slot.routine_id, slot.local_date, new Date(Date.parse(`${slot.local_date}T00:00:00Z`) - KEPT_DAYS * 86_400_000).toISOString().slice(0, 10))
}

const dayWords = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
/** A card the shown run kept without reading its tool again (`carryForward`): the check that last found it was claimed before the one it stands on. */
export const isKept = (row: { claimed_at_ms: number; found_claimed_at_ms: number | null }): boolean => row.found_claimed_at_ms !== null && row.found_claimed_at_ms < row.claimed_at_ms
/** What a kept card says of its age, in the brand's day and clock: `still open from Mon, Jun 1, not checked again`, or `from 7:30 AM` for a check of the same day. */
export function keptWords(foundMs: number, today: string, zone: (ms: number) => { date: string; time: string }): string {
  const { date, time } = zone(foundMs)
  return `still open from ${date === today ? clockWords(time) : dayWords.format(Date.parse(`${date}T00:00:00Z`))}, not checked again`
}

/**
 * Dedupe rule 7's reads, before the batch: which of these ids are already stored for the date, whether a valid run of the
 * same routine and date was claimed before this slot (then a find is a later check's), and whether one claimed after it
 * has already ended (this run then ends behind a newer one: Today shows the newer run, so this one rings nothing).
 */
export async function earlierFinds(db: D1Database, slot: Pick<EndSlot, 'routine_id' | 'local_date' | 'claimed_at_ms'>, ids: readonly string[]): Promise<{ stored: Set<string>; laterCheck: boolean; overtaken: boolean }> {
  const stored = new Set<string>()
  // D1 binds at most 100 parameters per statement; a result has at most ITEMS_MAX (15) items.
  if (ids.length > 0) {
    const rows = await db.prepare(`SELECT id FROM today_items WHERE local_date = ? AND id IN (${ids.map(() => '?').join(', ')})`).bind(slot.local_date, ...ids).all<{ id: string }>()
    for (const r of rows.results) stored.add(r.id)
  }
  const around = await db.prepare(
    `SELECT EXISTS (SELECT 1 FROM routine_slots WHERE routine_id = ?1 AND local_date = ?2 AND ${VALID_SLOT} AND claimed_at_ms < ?3) AS earlier,
            EXISTS (SELECT 1 FROM routine_slots WHERE routine_id = ?1 AND local_date = ?2 AND ${VALID_SLOT} AND claimed_at_ms > ?3) AS newer`,
  ).bind(slot.routine_id, slot.local_date, slot.claimed_at_ms).first<{ earlier: number; newer: number }>()
  if (around === null) throw new Error('earlierFinds: the slot read returned no row')
  return { stored, laterCheck: around.earlier === 1, overtaken: around.newer === 1 }
}

/** The smallest move of the week's sales against the week before that makes a lead (the prompt's "10% or more"). */
export const SALES_CHANGE_MIN = 10

/** A minor amount in the currency's own major units, whole, with its symbol ("$18,420"). */
function wholeMoney(minor: number, currency: string): string {
  const digits = currencyDigits(currency)
  if (digits === undefined) throw new Error(`salesChangeLead: no minor digits for ${currency}`)
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(Math.round(minor / 10 ** digits))
}

/**
 * The sales-change lead, worked out in code from the summary the figures task stored for `localDate`: the last 7
 * closed days against the 7 before, the same days and sums Today's Sales figure shows, so the two always agree. Null
 * when that date has no summary yet (the day's first check runs before its figures are read), when either week is
 * unknown or the week before sold nothing, or when sales moved less than `SALES_CHANGE_MIN` percent. The model's own
 * sales-change lead is never kept: a percent from model arithmetic could disagree with the figure beside it.
 */
export async function salesChangeLead(db: D1Database, localDate: string): Promise<MorningCheckLead | null> {
  const row = await db.prepare('SELECT summary_json FROM today_summaries WHERE local_date = ?').bind(localDate).first<{ summary_json: string }>()
  if (row === null) return null
  const sales = TodaySummaryReadSchema.parse(JSON.parse(row.summary_json))?.sales ?? null
  const before = sales?.previous ?? null
  if (sales === null || before === null || before.minor <= 0 || before.currency !== sales.total.currency) return null
  const change = ((sales.total.minor - before.minor) / before.minor) * 100
  if (Math.abs(change) < SALES_CHANGE_MIN) return null
  const value = `${Math.abs(change).toFixed(1)}%`
  // Past 999.9% the question's value can't name it; such a week reads better as the plain question anyway.
  if (!LEAD_VALUE.test(value)) return null
  const currency = sales.total.currency
  const fact = `${wholeMoney(sales.total.minor, currency)} in the last 7 days, ${change > 0 ? 'up' : 'down'} from ${wholeMoney(before.minor, currency)} the 7 days before`
  return { kind: 'sales-change', tool: 'shopify', fact, value }
}

/**
 * The leads with `sales` as the sales change: the model's own sales-change lead is replaced where it stood, or `sales`
 * is added last, or none stays when `sales` is null (no figures for the day yet, or no clear move).
 */
export function withSalesLead(leads: readonly MorningCheckLead[], sales: MorningCheckLead | null): MorningCheckLead[] {
  const at = leads.findIndex(l => l.kind === 'sales-change')
  const rest = leads.filter(l => l.kind !== 'sales-change')
  if (sales === null) return rest
  return (at < 0 ? [...rest, sales] : [...rest.slice(0, at), sales, ...rest.slice(at)]).slice(0, LEADS_MAX)
}
