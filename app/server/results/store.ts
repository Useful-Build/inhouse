// Results' read (route 190): the period's checks, cards, approved changes and finished fixes from D1, counted by
// results.ts. It writes nothing and asks no tool, store or model. Titles and tasks go only to who may open them anywhere
// else: a card's title to whoever may view the card, a task to the person who started it.
import type { Money } from '../../shared/contract/common.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { RESULTS_PERIOD } from '../../shared/contract/results.ts'
import type { ResultsAnswer, ResultsChange, ResultsMoney } from '../../shared/contract/results.ts'
import { OWN_WORDS } from '../../shared/audit-text.ts'
import { CEILING_OPERATIONS, OWN_OPERATION, operationData } from '../../shared/packs/installed.ts'
import type { CeilingOperationKey } from '../../shared/packs/installed.ts'
import { all, first, stmt } from '../db/sql.ts'
import { stepsTitle } from '../outbox/group/card.ts'
import { mayView } from '../outbox/store.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { partOf, stepFlags } from '../today/fix-result.ts'
import type { FixStep } from '../today/fix-result.ts'
import { brandZone } from '../today/result.ts'
import { receiptOf, storedLeftOut, storedSkippedTools } from '../today/view.ts'
import { instantOf, intlZone } from '../routines/slots.ts'
import { HOLD_MS, countChanges, groupBy, heldState, problems, worst } from './results.ts'
import type { Check, Counts, Find } from './results.ts'

const DAY = 86_400_000
/** How far before the period its first problem may have begun: a problem that began earlier belongs to that time. */
const BEFORE_MS = 31 * DAY
/** The operations whose amount is money moved or committed, and what the page calls it. */
const MONEY: Readonly<Record<string, ResultsMoney>> = { 'shopify.refund.create': 'refunds', [OWN_OPERATION]: 'purchase_orders' }

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const plus = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)

/** The period's first day and the day after its last; null for a week that doesn't start on a Monday, or no real date. */
export function periodDays(period: string): { from: string; to: string } | null {
  if (!RESULTS_PERIOD.test(period)) return null
  if (!period.startsWith('week-')) {
    const from = `${period}-01`
    return { from, to: `${plus(from, 31).slice(0, 7)}-01` }
  }
  const from = period.slice('week-'.length)
  const at = new Date(`${from}T00:00:00Z`)
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== from || at.getUTCDay() !== 1 ? null : { from, to: plus(from, 7) }
}

interface SlotRow { slot_key: string; chat_id: string; turn_id: string | null; local_date: string; claimed_at_ms: number; ended_at_ms: number; result_text: string | null; skipped_tools_json: string | null; left_out_json: string | null }
interface FindRow { id: string; kind: string; date: string; sev: string; first_ms: number; last_ms: number; first_slot: string; last_slot: string | null; records: string; title: string }
interface ChangeRow {
  card: string; step: number | null; label: string; title: string; operation: string; asked_by: string; approver: string; approved_by: string; approved_at_ms: number
  state: string; records: number; tool_error: number | null; already: number | null; partial: string | null; in_part: number; hold_refused: FixStep['holdRefused']; task: string | null; minor: number | null; currency: string | null
}
interface FixRow { id: string; kind: string; chat_id: string; started_by: string; fixed_at_ms: number; line: string; title: string | null; records: string | null; gone: number }

const VALID = "state = 'ended' AND (failure IS NULL OR failure = 'incomplete')"

/**
 * The kinds a check read in full. One the team's rules left anything out of isn't: the check can't say it was clear. A
 * check that found more than it had cards for leaves the kinds it didn't card unsaid.
 */
function readsOf(s: SlotRow): Set<string> {
  if (/; showing \d+/.test(s.result_text ?? '')) return new Set()
  const skipped = storedSkippedTools(s.skipped_tools_json, s.ended_at_ms) ?? []
  const receipt = receiptOf({ ...s, local_time: null, state: 'ended', reason: null, failure: null }, new Set(), skipped, storedLeftOut(s.left_out_json)) ?? []
  return new Set(receipt.filter(r => r.state === 'clear').map(r => r.key))
}

const whatOf = (operation: string): string =>
  ((CEILING_OPERATIONS as readonly string[]).includes(operation) ? operationData(operation as CeilingOperationKey).title : operation === OWN_OPERATION ? OWN_WORDS : 'A change in a connected tool')

/**
 * The changes a person said yes to in the period, one row per single change or item the yes covered. A standing
 * permission's and a switch's are no one's yes. A step that never ran because the fix stopped halfway lost its approval
 * (outbox/group/stop.ts), so the yes its card got is read from the steps beside it that kept theirs. A connected tool's
 * read can ask first too (its card says `reads`): a yes to it changed nothing, so it's left out.
 * The items a stop moved off a batch (outbox/batch/send.ts) never ran on its yes, until their new card has a yes of its
 * own and counts them. Ones an answer left out move as it's given; a stop comes after, so its card is the later one.
 * That new card may be answered in part too: the rest moves on again and still belongs to the first yes. `moved` follows
 * those cards; a change made after the yes that joined one of them was never covered by it.
 */
const approvedRows = (db: D1Database, viewer: string, fromMs: number, toMs: number): Promise<ChangeRow[]> => {
  const said = (t: string) => `${t}.approved_by LIKE 'm\\_%' ESCAPE '\\' AND ${t}.state <> 'waiting'`
  const yes = `approved_at_ms >= ? AND approved_at_ms < ? AND ${said('outbox_actions')}`
  const card = `COALESCE(a.group_id, a.id) AS card, a.group_step AS step, json_extract(a.card_json, '$.label') AS label, json_extract(a.card_json, '$.title') AS title,
    a.operation, a.asked_by, a.approver, y.by AS approved_by, y.at AS approved_at_ms,
    (SELECT c.id FROM chats c WHERE c.id = a.chat_id AND c.owner_id = ? AND c.deleted_at_ms IS NULL) AS task`
  const changes = "json_extract(a.card_json, '$.reads') IS NOT 1"
  // A purchase order's units are its total (outbox/operations/purchase-order-create.ts); a refund names its amount.
  const amount = `CASE a.operation WHEN '${OWN_OPERATION}' THEN a.units ELSE json_extract(a.args_json, '$.amount.minor') END AS minor,
    json_extract(a.args_json, CASE a.operation WHEN '${OWN_OPERATION}' THEN '$.currency' ELSE '$.amount.currency' END) AS currency`
  // CROSS JOIN keeps SQLite's order: the items are searched only for a batch that was stopped (`moved_from` has no index).
  return all<ChangeRow>(db, stmt(
    `WITH RECURSIVE y AS (
       SELECT id, approved_by AS by, approved_at_ms AS at FROM outbox_actions WHERE ${yes}
       UNION ALL
       SELECT r.id, g.by, g.at FROM outbox_actions r
         JOIN (SELECT group_id, MIN(approved_by) AS by, MIN(approved_at_ms) AS at FROM outbox_actions WHERE group_id IS NOT NULL AND ${yes} GROUP BY group_id) g ON g.group_id = r.group_id
        WHERE r.state = 'withdrawn' AND r.approved_at_ms IS NULL),
     moved AS (
       SELECT a.id AS yes_id, m.id AS card FROM y JOIN outbox_actions a ON a.id = y.id CROSS JOIN outbox_items i ON i.moved_from = a.id JOIN outbox_actions m ON m.id = i.action_id
        WHERE a.kind = 'batch' AND a.lapsed_reason IS NOT NULL AND m.created_at_ms > a.approved_at_ms
       UNION
       SELECT v.yes_id, m.id FROM moved v JOIN outbox_actions c ON c.id = v.card CROSS JOIN outbox_items i ON i.moved_from = c.id JOIN outbox_actions m ON m.id = i.action_id
        WHERE (${said('c')} AND m.created_at_ms > c.approved_at_ms) IS NOT 1)
     SELECT ${card}, a.state, a.records, ${stepFlags('a.result_json')}, ${amount}, 0 AS n
       FROM y JOIN outbox_actions a ON a.id = y.id WHERE a.kind = 'single' AND ${changes}
     UNION ALL
     SELECT ${card}, CASE WHEN i.state <> 'pending' THEN i.state WHEN a.state IN ('approved', 'sending') THEN 'approved' ELSE 'withdrawn' END, i.records, ${stepFlags('i.result_json')}, NULL, NULL, i.n
       FROM y JOIN outbox_actions a ON a.id = y.id JOIN outbox_items i ON i.action_id = a.id AND i.n <= a.approved_upto WHERE a.kind = 'batch' AND ${changes}
     UNION ALL
     SELECT ${card}, 'withdrawn', i.records, ${stepFlags('NULL')}, NULL, NULL, a.approved_upto + i.n
       FROM y JOIN outbox_actions a ON a.id = y.id JOIN moved v ON v.yes_id = a.id JOIN outbox_actions m ON m.id = v.card
         JOIN outbox_items i ON i.action_id = m.id AND i.created_at_ms <= a.approved_at_ms
        WHERE ${changes} AND (${said('m')}) IS NOT 1
     ORDER BY approved_at_ms DESC, card, step, n`, fromMs, toMs, fromMs, toMs, viewer, viewer, viewer))
}

/** What a card's changes that went out moved, by what for and currency. Only a viewer who may open the card gets its amounts. */
const moneyOf = (rows: readonly ChangeRow[]): { what: ResultsMoney; total: Money }[] => rows.flatMap(r => {
  const what = MONEY[r.operation]
  if (what === undefined || partOf(stepOf(r)) !== 'done') return []
  if (r.minor === null || r.currency === null) throw new Error(`results: ${r.operation} went out with no amount (${r.card})`)
  return [{ what, total: { minor: r.minor, currency: r.currency } }]
})
const addUp = (all: readonly { what: ResultsMoney; total: Money }[]) => [...groupBy(all, m => `${m.what} ${m.total.currency}`).values()]
  .map(of => ({ what: of[0]!.what, count: of.length, total: { minor: of.reduce((n, m) => n + m.total.minor, 0), currency: of[0]!.total.currency } }))

export function resultsStore({ db }: { db: D1Database }) {
  return {
    /** Null: no such period. */
    async read(period: string, viewer: { memberId: string; role: 'member' | 'admin' }, nowMs: number): Promise<ResultsAnswer | null> {
      const days = periodDays(period)
      if (days === null) return null
      const zone = intlZone(await brandZone(db))
      const [fromMs, toMs] = [instantOf(zone, days.from, '00:00'), instantOf(zone, days.to, '00:00')]
      const [slots, found, changed, fixes, oldest] = await Promise.all([
        all<SlotRow>(db, stmt(
          `SELECT slot_key, chat_id, turn_id, local_date, claimed_at_ms, ended_at_ms, result_text, skipped_tools_json, left_out_json FROM routine_slots
            WHERE routine_id = ? AND ${VALID} AND claimed_at_ms >= ? ORDER BY claimed_at_ms`, MORNING_CHECK_ROUTINE, fromMs - BEFORE_MS)),
        all<FindRow>(db, stmt(
          `SELECT i.id, i.key AS kind, json_extract(i.item_json, '$.title') AS title, i.local_date AS date, json_extract(i.item_json, '$.sev') AS sev, COALESCE(s.claimed_at_ms, i.created_at_ms) AS first_ms,
              MAX(COALESCE(s.claimed_at_ms, i.created_at_ms), COALESCE(i.found_claimed_at_ms, i.claimed_at_ms)) AS last_ms, COALESCE(i.first_slot_key, i.slot_key) AS first_slot,
              CASE WHEN i.claimed_at_ms = COALESCE(i.found_claimed_at_ms, i.claimed_at_ms) THEN i.slot_key END AS last_slot,
              (SELECT json_group_array(json_extract(r.value, '$.n')) FROM json_each(i.item_json, '$.sources') r) AS records
            FROM today_items i LEFT JOIN routine_slots s ON s.slot_key = i.first_slot_key WHERE i.created_at_ms >= ?`, fromMs - BEFORE_MS)),
        approvedRows(db, viewer.memberId, fromMs, toMs),
        all<FixRow>(db, stmt(
          `SELECT f.id, f.kind, f.chat_id, f.started_by, f.fixed_at_ms, f.line, (SELECT json_extract(i.item_json, '$.title') FROM today_items i WHERE i.id = f.item_id) AS title,
              f.records_json AS records,
              NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = f.chat_id AND c.deleted_at_ms IS NULL) AS gone
            FROM today_fixes f WHERE f.fixed_at_ms >= ? AND f.fixed_at_ms < ? ORDER BY f.fixed_at_ms DESC, f.id`, fromMs, toMs)),
        first<{ date: string | null }>(db, stmt(`SELECT MIN(local_date) AS date FROM routine_slots WHERE routine_id = ? AND ${VALID}`, MORNING_CHECK_ROUTINE)),
      ])
      const known = (kind: string): kind is ProblemKey => Object.hasOwn(PROBLEM_KINDS, kind)
      const checks: Check[] = slots.map(s => ({ slot: s.slot_key, atMs: s.claimed_at_ms, reads: readsOf(s), leftOut: new Set(storedLeftOut(s.left_out_json).map(l => l.kind)) }))
      const finds: Find[] = found.filter(f => known(f.kind)).map(f => ({
        id: f.id, kind: f.kind, date: f.date, sev: f.sev, firstMs: f.first_ms, lastMs: f.last_ms, firstSlot: f.first_slot, lastSlot: f.last_slot, records: JSON.parse(f.records) as string[],
      }))
      const titleOf = new Map(found.map(f => [f.id, f.title]))
      const slotOf = new Map(slots.map(s => [s.slot_key, s]))
      // The store check is a system routine: its runs are the whole team's to read (run-access.ts).
      const run = (slot: string | null) => {
        const s = slot === null ? undefined : slotOf.get(slot)
        return s === undefined || s.turn_id === null ? {} : { run: { routineId: MORNING_CHECK_ROUTINE, chatId: s.chat_id } }
      }
      const cards = [...groupBy(changed, r => r.card)].map(([id, rows]): ResultsChange => {
        const one = rows[0]!
        const counts = countChanges(rows.map(stepOf))
        const mine = mayView({ asked_by: one.asked_by, approver: one.approver }, viewer) || one.approved_by === viewer.memberId
        const steps = new Set(rows.map(r => r.step))
        const what = steps.size > 1 ? stepsTitle(steps.size, rows.map(r => r.label)) : mine ? one.title : whatOf(one.operation)
        const money = addUp(moneyOf(rows)).map(({ total, ...m }) => ({ ...m, currency: total.currency, ...(mine ? { total } : {}) }))
        return { id, what, at: instant(one.approved_at_ms), by: one.approved_by, ...counts, taskId: one.task, money }
      })
      return {
        period, ...days,
        firstMonth: oldest?.date?.slice(0, 7) ?? null,
        checks: slots.filter(s => s.claimed_at_ms >= fromMs && s.claimed_at_ms < toMs).length,
        found: problems(finds, checks)
          .filter(p => p.finds[0]!.date >= days.from && p.finds[0]!.date < days.to)
          .sort((a, b) => b.finds[0]!.firstMs - a.finds[0]!.firstMs || a.kind.localeCompare(b.kind))
          .map(p => ({
            id: p.finds[0]!.id, kind: p.kind, name: PROBLEM_KINDS[p.kind as ProblemKey].name, title: titleOf.get(p.finds[0]!.id)!, sev: worst(p),
            first: p.finds[0]!.date, last: p.finds.at(-1)!.date, open: p.open, ...run(p.finds[0]!.firstSlot),
          })),
        changes: { ...sum(cards), rows: cards },
        fixes: fixes.filter(f => known(f.kind)).map(f => {
          const { state, slot, leftOut } = heldState({ kind: f.kind, closedMs: f.fixed_at_ms, records: f.records === null ? [] : JSON.parse(f.records) as string[] }, finds, checks, nowMs)
          return {
            id: f.id, kind: f.kind, name: PROBLEM_KINDS[f.kind as ProblemKey].name, title: f.title, state, ...(leftOut ? { leftOut } : {}), closedAt: instant(f.fixed_at_ms), dueAt: instant(f.fixed_at_ms + HOLD_MS),
            line: f.line, by: f.started_by, taskId: f.started_by === viewer.memberId && f.gone === 0 ? f.chat_id : null, ...run(slot),
          }
        }),
        money: addUp(moneyOf(changed)),
      }
    },
  }
}
export type ResultsStore = ReturnType<typeof resultsStore>

const stepOf = (r: ChangeRow): FixStep => ({
  state: r.state, records: r.records, same: '', toolError: r.tool_error === 1, already: r.already === 1,
  partial: r.partial === null ? null : JSON.parse(r.partial) as FixStep['partial'], inPart: r.in_part === 1, atMs: 0, sentBackAtMs: null, hold: null, holdRefused: r.hold_refused,
})
const sum = (cards: readonly Counts[]): Counts => {
  const of = (k: keyof Counts) => cards.reduce((n, c) => n + c[k], 0)
  return { approved: of('approved'), done: of('done'), notDone: of('notDone'), unclear: of('unclear'), open: of('open') }
}
