// Results against the records, on the real D1 and the real store. Ways it can fail, written first:
//  1. a problem counted twice because it stayed for days, or once when a check found it gone in between;
//  2. a check that couldn't read an area, or that a team's rule had leave something out, read as having found nothing there;
//  3. a change counted that no person approved (a standing permission's, a switch's, one still waiting), or an item that
//     joined its card after the yes, or a connected tool's read that asked first;
//  4. approved and what became of it not adding up, a step a halfway stop left lost or read as done, or money counted for a
//     refund that didn't go out or missed inside a whole fix;
//  5. a fix said to hold with no check that looked once its 7 days were over, or when its record was found again; or said to come
//     back for another record that same day's card names now;
//  6. a record on the edge of the period counted in both months or in neither, in any zone;
//  7. a card's title, amount or a task shown to someone who may not open it;
//  8. the changes a stop moved off an approved batch left out of what that yes covered, or counted twice once the new card
//     has a yes of its own, or items an answer moved on before (never covered) counted with them.
//  9. a fix whose kind a team's rule left out of the checks reads as one nobody can tell about.
// The recount here is the test's own, from the story it wrote, never through results.ts.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect } from 'vitest'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { ResultsAnswerSchema } from '../../shared/contract/results.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { itemId } from '../today/ids.ts'
import { itemUpsert } from '../today/result.ts'
import { slotRows } from '../today/test-kit.ts'
import { readsTogether } from '../testing/reads-together.ts'
import { stopBatch } from '../outbox/batch/send.ts'
import { itemHub, pass } from '../outbox/batch/test-support.ts'
import { ASKER, fresh, notices, outbox, requestCtx, rowOf, world } from '../outbox/test-support.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { heldState } from './results.ts'
import { resultsStore } from './store.ts'

const db = env.DB
const store = resultsStore({ db })
/** The store for the recount, which reads eight answers of six statements each after every story. */
const recounted = resultsStore({ db: readsTogether(db) })
const DAY = 86_400_000
const HOUR = 3_600_000
const ZONES = ['America/New_York', 'Europe/Berlin', 'Pacific/Auckland'] as const
const ANA = 'm_res_ana', BO = 'm_res_bo', CY = 'm_res_cy'
const ANA_TASK = `c_${'a'.repeat(22)}`
/** The task each one's changes were asked in. */
const TASK_OF: Record<string, string> = { [ANA]: ANA_TASK, [BO]: `c_${'b'.repeat(22)}` }
const GAP = { 'late-orders': 'orders', oversold: 'products' } as const
type Kind = keyof typeof GAP
const KINDS = Object.keys(GAP) as Kind[]
/** Noon UTC on a Monday near a month's end, so stories cross both a week and a month. */
const START = Date.parse('2026-06-22T12:00:00Z')
// One a zone: making a formatter costs far more than using it, and the recount asks for tens of thousands of dates.
const DATES = new Map(ZONES.map(tz => [tz as string, new Intl.DateTimeFormat('en-CA', { timeZone: tz, dateStyle: 'short' })]))
const localDate = (ms: number, tz: string) => DATES.get(tz)!.format(ms)

/** `left`: a team's rule left more of the kind out. `leftOut`: it left out all there was. */
type Saw = { how: 'found'; records: string[]; left: boolean } | { how: 'clear' } | { how: 'unread' } | { how: 'leftOut' }
/** Whether a check can say the kind is gone or still there. */
const looked = (s: Saw) => s.how === 'clear' || (s.how === 'found' && !s.left)
const records = fc.uniqueArray(fc.constantFrom('#1', '#2', '#3', '#4'), { minLength: 1, maxLength: 3 })
const saw: fc.Arbitrary<Saw> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ how: fc.constant('found' as const), records, left: fc.integer({ min: 0, max: 5 }).map(i => i === 0) }) },
  { weight: 4, arbitrary: fc.constant({ how: 'clear' as const }) },
  { weight: 1, arbitrary: fc.constant({ how: 'unread' as const }) },
  { weight: 1, arbitrary: fc.constant({ how: 'leftOut' as const }) },
)
/** One step of a whole fix: how it ended (`lapsed`: a halfway stop took its approval back), its refund's amount, and whether it only reads. */
interface Stepped { state: 'sent' | 'failed' | 'needs_check' | 'approved' | 'lapsed'; refund: number | null; reads: boolean }
interface Action { asked: string; approver: string; by: string | null; state: string; refund: number | null; items: string[] | null; upto: number; toolError: boolean; steps: Stepped[] | null; ended: 'withdrawn' | 'undone' | 'failed' | null; reads: boolean }
const reads = fc.integer({ min: 0, max: 3 }).map(i => i === 0)
const stepped = (...states: Stepped['state'][]): fc.Arbitrary<Stepped> => fc.record({ state: fc.constantFrom(...states), refund: fc.option(fc.integer({ min: 1, max: 90_000 }), { nil: null }), reads })
const action: fc.Arbitrary<Action> = fc.record({
  asked: fc.constantFrom(ANA, BO), approver: fc.constantFrom(ANA, BO), by: fc.constantFrom(ANA, BO, BO, 'grant:pg_1', 'switch', null),
  state: fc.constantFrom('sent', 'sent', 'failed', 'needs_check', 'approved', 'withdrawn'),
  refund: fc.option(fc.integer({ min: 1, max: 90_000 }), { nil: null }),
  items: fc.option(fc.array(fc.constantFrom('sent', 'sent', 'failed', 'needs_check', 'pending', 'withdrawn'), { minLength: 1, maxLength: 5 }), { nil: null }),
  upto: fc.integer({ min: 1, max: 5 }), toolError: fc.boolean(), reads,
  // A batch stopped on its own row: the items it never ran stay pending.
  ended: fc.option(fc.constantFrom('withdrawn' as const, 'undone' as const, 'failed' as const), { nil: null, freq: 3 }),
  // The first step always keeps its approval: with none sent, a stopped fix goes back to waiting.
  steps: fc.option(fc.tuple(stepped('sent', 'failed', 'needs_check', 'approved'), fc.array(stepped('sent', 'sent', 'failed', 'approved', 'lapsed', 'lapsed'), { minLength: 1, maxLength: 3 })).map(([one, more]) => [one, ...more]), { nil: null }),
})
type Step = { do: 'check'; saw: Record<Kind, Saw>; failed: boolean } | { do: 'action'; a: Action } | { do: 'fix'; kind: Kind; kept: boolean; finished: boolean; outcome: string }
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ do: fc.constant('check' as const), saw: fc.record({ 'late-orders': saw, oversold: saw }), failed: fc.integer({ min: 0, max: 7 }).map(n => n === 0) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('action' as const), a: action }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('fix' as const), kind: fc.constantFrom(...KINDS), kept: fc.integer({ min: 0, max: 5 }).map(i => i > 0),
    // Its task may have moved the outcome on since; one that never finished (a reorder, held orders) is no fix.
    finished: fc.integer({ min: 0, max: 5 }).map(i => i > 0), outcome: fc.constantFrom('done', 'done', 'partly') }) },
)
/** Each step with the hours since the one before it: seldom more than a day, so checks run through most fixes' 7 days. */
const story = fc.array(fc.tuple(fc.integer({ min: 1, max: 40 }), step), { minLength: 5, maxLength: 28 })

beforeEach(async () => {
  await db.batch([[ANA, 'member'], [BO, 'admin'], [CY, 'member']].map(([id, role]) =>
    db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(id, role, id)))
})
const clean = (tz: string) => db.batch(cleaning(tz))
const cleaning = (tz: string): D1PreparedStatement[] => [
  ...['today_fixes', 'today_items', 'tool_calls', 'routine_slots', 'outbox_items', 'outbox_actions'].map(t => db.prepare(`DELETE FROM ${t}`)),
  db.prepare('DELETE FROM chats WHERE owner_id IN (?, ?)').bind(ANA, BO),
  ...Object.entries(TASK_OF).map(([who, id]) => db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Task', 1, 1)").bind(id, who)),
  db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', ?, 1, 1, ?, 'r') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json").bind(JSON.stringify(tz), BO),
]

let n = 0
// Each adds its card's rows to `rows` and gives its id.
function addSteps(rows: D1PreparedStatement[], a: Action, at: number): string {
  const ids = a.steps!.map(() => `ac_${String(++n).padStart(22, '0')}`)
  for (const [i, s] of a.steps!.entries()) {
    // A card nobody answered has every step waiting, and one that only ever waited lost no approval.
    const lapsed = a.by !== null && s.state === 'lapsed'
    rows.push(db.prepare(
      `INSERT INTO outbox_actions (id, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key, args_json, payload_hash,
          records, units, card_json, approved_by, approved_at_ms, lapsed_reason, expires_at_ms, created_at_ms, updated_at_ms, kind, items_n, group_id, group_step)
        VALUES (?, ?, 'exact', 'chat', 'tool', ?, ?, ?, 'shopify:store', 1, ?, 1, '{}', 'k', ?, 'h', 1, 1, ?, ?, ?, ?, 9e15, ?, ?, 'single', 0, ?, ?)`,
    ).bind(ids[i], a.by === null ? 'waiting' : lapsed ? 'withdrawn' : s.state, a.asked, a.approver, TASK_OF[a.asked]!, s.refund === null ? 'shopify.order.tag_add' : 'shopify.refund.create',
      JSON.stringify(s.refund === null ? {} : { amount: { minor: s.refund, currency: 'USD' } }), JSON.stringify({ title: `Secret ${ids[i]}`, lines: [], label: 'Shopify', ...(s.reads ? { reads: true } : {}) }),
      lapsed ? null : a.by, lapsed || a.by === null ? null : at, lapsed ? 'paused' : null, at, at, ids[0], i + 1))
  }
  return ids[0]!
}
function addAction(rows: D1PreparedStatement[], a: Action, at: number): string {
  if (a.steps !== null) return addSteps(rows, a, at)
  const id = `ac_${String(++n).padStart(22, '0')}`
  const batch = a.items !== null
  const args = JSON.stringify(a.refund !== null && !batch ? { amount: { minor: a.refund, currency: 'USD' } } : {})
  const operation = a.refund !== null && !batch ? 'shopify.refund.create' : 'shopify.order.tag_add'
  rows.push(db.prepare(
    `INSERT INTO outbox_actions (id, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key, args_json, payload_hash,
        records, units, card_json, approved_by, approved_at_ms, result_json, expires_at_ms, created_at_ms, updated_at_ms, kind, items_n, approved_upto)
      VALUES (?, ?, 'exact', 'chat', 'tool', ?, ?, ?, 'shopify:store', 1, ?, 1, '{}', 'k', ?, 'h', 1, 1, ?, ?, ?, ?, 9e15, ?, ?, ?, ?, ?)`,
  ).bind(id, a.by === null ? 'waiting' : batch ? batchState(a) : a.state, a.asked, a.approver, TASK_OF[a.asked]!, operation, args, JSON.stringify({ title: `Secret ${id}`, lines: [], label: 'Shopify', ...(a.reads ? { reads: true } : {}) }), a.by, a.by === null ? null : at,
    a.toolError && a.state === 'sent' ? '{"toolError":true}' : null, at, at, batch ? 'batch' : 'single', a.items?.length ?? 0, batch ? Math.min(a.upto, a.items!.length) : null))
  for (const [i, state] of (a.items ?? []).entries()) {
    rows.push(db.prepare(
      `INSERT INTO outbox_items (item_id, action_id, n, chat_id, args_json, payload_hash, line, records, units, state, created_at_ms, updated_at_ms) VALUES (?, ?, ?, 'c_res', '{}', 'h', 'l', 1, 1, ?, ?, ?)`,
    ).bind(`oi_res${++n}`, id, i + 1, state, at, at))
  }
  return id
}

const BECAME: Record<string, 'done' | 'notDone' | 'unclear' | 'open'> = { sent: 'done', failed: 'notDone', withdrawn: 'notDone', needs_check: 'unclear', approved: 'open', pending: 'open', lapsed: 'notDone' }
const batchState = (a: Action) => a.ended ?? 'approved'
/** What became of each change the card's yes covered: none for a read. */
const outcomesOf = (a: Action): string[] => (a.steps !== null ? a.steps.filter(s => !s.reads).map(s => s.state)
  : a.reads ? []
  : a.items === null ? [a.state === 'sent' && a.toolError ? 'failed' : a.state] : a.items.slice(0, Math.min(a.upto, a.items.length)).map(s => (s === 'pending' && batchState(a) !== 'approved' ? 'withdrawn' : s)))
const refundsOf = (a: Action): number[] => (a.steps !== null ? a.steps.flatMap(s => (s.state === 'sent' && s.refund !== null && !s.reads ? [s.refund] : []))
  : !a.reads && a.items === null && a.refund !== null && a.state === 'sent' && !a.toolError ? [a.refund] : [])

describe('Results', () => {
  test.prop([story, fc.constantFrom(...ZONES)], { numRuns: runs('default') })('every number is a recount of the records, in any period', async (steps, tz) => {
    // The story's rows, written in one batch once it's told: a trip for each would be nearly all this test's time.
    const rows = cleaning(tz)
    let now = START
    /** What the story says of each kind, in order: what every check that gave a result saw. */
    const seen: { at: number; date: string; saw: Record<Kind, Saw> }[] = []
    const actions: { id: string; at: number; a: Action }[] = []
    const fixes: { id: string; kind: Kind; at: number; chat: string; records: string[] | null }[] = []
    for (const [hours, s] of steps) {
      now += hours * HOUR
      const date = localDate(now, tz)
      if (s.do === 'check') {
        const gaps = KINDS.filter(k => s.saw[k].how === 'unread').map(k => GAP[k])
        // Results reads no stock, so the slot comes without the stock reads.
        const slot = slotRows({
          claimed: now, kind: 'manual', localDate: date, state: 'ended', ended: now + 1000,
          failure: s.failed ? 'run_failed' : gaps.length > 0 ? 'incomplete' : null, text: gaps.length > 0 ? `found 1 thing; couldn't read ${gaps.join(', ')}` : 'found 1 thing',
        })
        const left = KINDS.filter(k => { const one = s.saw[k]; return one.how === 'leftOut' || (one.how === 'found' && one.left) })
          .map(kind => ({ rule: `cr_${'a'.repeat(22)}`, kind, count: 1, sev: PROBLEM_KINDS[kind].sevs[0] }))
        rows.push(...slot.rows)
        if (left.length > 0) rows.push(db.prepare('UPDATE routine_slots SET left_out_json = ? WHERE slot_key = ?').bind(JSON.stringify(left), slot.key))
        if (s.failed) continue
        for (const key of KINDS) {
          const one = s.saw[key]
          if (one.how !== 'found') continue
          const item = {
            id: await itemId(key, date), key: key as ProblemKey, sev: PROBLEM_KINDS[key].sevs[0]!, area: PROBLEM_KINDS[key].area, title: `${key} ${date}`, sub: '', cost: null, costNote: '', next: 'Next', found: [],
            sources: one.records.map(r => ({ n: r, text: '' })), since: null, foundAt: { iso: new Date(now).toISOString(), ms: now }, routineRun: slot.runId,
          }
          rows.push(itemUpsert(db, { slot_key: slot.key, local_date: date, claimed_at_ms: now }, slot.runId, item, now))
        }
        seen.push({ at: now, date, saw: s.saw })
      } else if (s.do === 'action') actions.push({ id: addAction(rows, s.a, now), at: now, a: s.a })
      else {
        // A fix is started from a card, so its kind was found: the newest day's card, as that day's last find left it.
        const from = seen.findLast(c => c.saw[s.kind].how === 'found')
        const card = from?.saw[s.kind]
        if (from === undefined || card?.how !== 'found') continue
        const id = `fx_res${++n}`
        const chat = `c_${String(n).padStart(22, '0')}`
        rows.push(db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Fix', 1, 1)").bind(chat, ANA), db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, fixed_at_ms, outcome, line, records_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '1 change done.', ?)")
          .bind(id, s.kind, await itemId(s.kind, from.date), chat, ANA, now - 1, now, s.finished ? now : null, s.outcome, s.kept ? JSON.stringify(card.records) : null))
        if (s.finished) fixes.push({ id, kind: s.kind, at: now, chat, records: s.kept ? card.records : null })
      }
    }
    await db.batch(rows)
    // Recount: the problems of each kind, one per unbroken run. Between two finds of one day the card can't say it was gone.
    const problems = KINDS.flatMap(kind => {
      const out: { kind: Kind; first: string; last: string; open: boolean }[] = []
      const foundOn = (checks: typeof seen, date: string) => checks.some(c => c.date === date && c.saw[kind].how === 'found')
      let gone = true
      for (const [i, c] of seen.entries()) {
        const s = c.saw[kind]
        if (s.how === 'found') {
          if (gone && out.at(-1)?.last !== c.date) out.push({ kind, first: c.date, last: c.date, open: true })
          else Object.assign(out.at(-1)!, { last: c.date, open: true })
          gone = false
        } else if (s.how === 'clear' && !(foundOn(seen.slice(0, i), c.date) && foundOn(seen.slice(i + 1), c.date))) {
          gone = true
          if (out.length > 0) out.at(-1)!.open = false
        }
      }
      return out
    })

    const periods = ['2026-06', '2026-07', '2026-08', 'week-2026-06-22', 'week-2026-06-29', 'week-2026-07-06']
    const [answers, other, admins] = await Promise.all([
      Promise.all(periods.map(async p => ResultsAnswerSchema.parse(await recounted.read(p, { memberId: ANA, role: 'member' }, now)))),
      recounted.read('2026-06', { memberId: CY, role: 'member' }, now),
      recounted.read('2026-06', { memberId: BO, role: 'admin' }, now),
    ])
    for (const r of answers) {
      const inside = (at: number) => localDate(at, tz) >= r.from && localDate(at, tz) < r.to
      expect(r.checks).toBe(seen.filter(c => inside(c.at)).length)
      const want = problems.filter(p => p.first >= r.from && p.first < r.to)
      expect(r.found.every(f => f.title === `${f.kind} ${f.first}`)).toBe(true)
      expect(r.found.map(f => ({ kind: f.kind, first: f.first, last: f.last, open: f.open })).sort(byText)).toEqual(want.sort(byText))

      const yes = actions.filter(x => x.a.by?.startsWith('m_') === true && inside(x.at) && outcomesOf(x.a).length > 0)
      const outcomes = yes.flatMap(({ a }) => outcomesOf(a)).map(s => BECAME[s]!)
      const of = (what: string) => outcomes.filter(o => o === what).length
      const { rows, ...counts } = r.changes
      expect(counts).toEqual({ approved: outcomes.length, done: of('done'), notDone: of('notDone'), unclear: of('unclear'), open: of('open') })
      expect(rows.map(x => x.id).sort()).toEqual(yes.map(x => x.id).sort())
      for (const row of rows) {
        const { a } = yes.find(x => x.id === row.id)!
        const own = [a.asked, a.approver, a.by].includes(ANA)
        expect({ named: row.what.startsWith('Secret'), task: row.taskId }).toEqual({ named: own && (a.steps === null || outcomesOf(a).length === 1), task: a.asked === ANA ? ANA_TASK : null })
        const refunds = refundsOf(a)
        const total = { minor: refunds.reduce((t, x) => t + x, 0), currency: 'USD' }
        expect(row.money).toEqual(refunds.length === 0 ? [] : [{ what: 'refunds', currency: 'USD', count: refunds.length, ...(own ? { total } : {}) }])
      }
      const refunded = yes.flatMap(({ a }) => refundsOf(a))
      expect(r.money).toEqual(refunded.length === 0 ? [] : [{ what: 'refunds', total: { minor: refunded.reduce((t, x) => t + x, 0), currency: 'USD' }, count: refunded.length }])

      const closed = fixes.filter(f => inside(f.at))
      expect(r.fixes.map(f => f.id).sort()).toEqual(closed.map(f => f.id).sort())
      for (const f of closed) {
        const shown = r.fixes.find(x => x.id === f.id)!
        const later = seen.filter(c => c.at > f.at)
        const looks = later.filter(c => c.at >= f.at + 7 * DAY && c.at <= f.at + 10 * DAY && looked(c.saw[f.kind]))
        // The first check after the 7 days says whether it held, so what that one found counts.
        const until = looks[0]?.at ?? f.at + 7 * DAY
        // The day's card keeps only its newest find, so an earlier one that day is gone from the records.
        const cards = later.filter((c, i) => c.at <= until || later.slice(0, i).some(e => e.date === c.date && e.at <= until && e.saw[f.kind].how === 'found'))
          .filter(c => c.saw[f.kind].how === 'found' && !later.some(e => e.at > c.at && e.date === c.date && e.saw[f.kind].how === 'found'))
        const back = cards.some(c => (c.saw[f.kind] as { records: string[] }).records.some(x => f.records?.includes(x)))
        // Found beside what a rule left out, it wasn't left out.
        const inTime = later.filter(c => c.at >= f.at + 7 * DAY && c.at <= f.at + 10 * DAY)
        const ruled = inTime.some(c => c.saw[f.kind].how === 'leftOut') && !inTime.some(c => c.saw[f.kind].how === 'found')
        expect(shown.leftOut === true).toBe(shown.state === 'unknown' && looks.length === 0 && ruled)
        expect({ id: f.id, state: shown.state, task: shown.taskId }).toEqual({ id: f.id, state: back ? 'back' : now < f.at + 7 * DAY || (looks.length === 0 && now < f.at + 10 * DAY) ? 'soon' : looks.length > 0 && !(f.records === null && cards.length > 0) ? 'held' : 'unknown', task: f.chat })
      }
    }
    // Every change and fix is in exactly one month.
    const months = answers.slice(0, 3)
    expect(months.reduce((t, r) => t + r.changes.approved, 0)).toBe(actions.filter(x => x.a.by?.startsWith('m_') === true).reduce((t, { a }) => t + outcomesOf(a).length, 0))
    expect(months.reduce((t, r) => t + r.fixes.length, 0)).toBe(fixes.length)
    // Someone else's task and card are never named, and an Admin may open every card.
    expect(other!.fixes.every(f => f.taskId === null) && other!.changes.rows.every(c => c.taskId === null && !c.what.startsWith('Secret'))).toBe(true)
    expect(admins!.changes.rows.every(c => !c.what.startsWith('A change'))).toBe(true)
  })

  test('a check just before the 7 days end never outweighs the one just after (failure 5)', () => {
    const [closedMs, end] = [START, START + 7 * DAY]
    const check = (slot: string, atMs: number) => ({ slot, atMs, reads: new Set(['late-orders']), leftOut: new Set<string>() })
    const [before, after] = [check('before', end - 23 * HOUR), check('after', end + HOUR)]
    const again = { id: 'i', kind: 'late-orders', date: '2026-07-06', sev: 'x', firstMs: after.atMs, lastMs: after.atMs, firstSlot: 'after', lastSlot: 'after', records: ['#1'] }
    const fix = { kind: 'late-orders', closedMs, records: ['#1'] }
    expect(heldState(fix, [], [before], end + HOUR / 2)).toEqual({ state: 'soon', slot: null })
    expect(heldState(fix, [again], [before, after], end + 2 * HOUR)).toEqual({ state: 'back', slot: 'after' })
    expect(heldState(fix, [], [before, after], end + 2 * HOUR)).toEqual({ state: 'held', slot: 'after' })
    expect(heldState(fix, [], [before], end + 3 * DAY)).toEqual({ state: 'unknown', slot: null })
  })

  test('a fix found again beside what a rule left out is not one the rule left out (failure 9)', () => {
    const end = START + 7 * DAY
    const checks = [1, 2].map(day => ({ slot: `s${day}`, atMs: end + day * DAY, reads: new Set<string>(), leftOut: new Set(['late-orders']) }))
    const fix = { kind: 'late-orders', closedMs: START, records: ['#1'] }
    const again = { id: 'i', kind: 'late-orders', date: '2026-06-30', sev: 'x', firstMs: end + DAY, lastMs: end + DAY, firstSlot: 's1', lastSlot: 's1', records: ['#1'] }
    expect(heldState(fix, [again], checks, end + 3 * DAY)).toEqual({ state: 'unknown', slot: null })
    expect(heldState(fix, [{ ...again, kind: 'oversold' }], checks, end + 3 * DAY)).toEqual({ state: 'unknown', slot: null, leftOut: true })
  })

  test('a fix whose kind a rule leaves out of every later check says so, never that nobody can tell (failure 9)', async () => {
    await clean('Europe/Berlin')
    const [chat, id] = [TASK_OF[ANA]!, `fx_res${++n}`]
    const rows = [db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, fixed_at_ms, outcome, line, records_json) VALUES (?, 'late-orders', 'td_ruled', ?, ?, ?, ?, ?, 'done', '1 change done.', '[\"#1\"]')")
      .bind(id, chat, ANA, START - 1, START, START)]
    for (let day = 1; day <= 10; day++) {
      const claimed = START + day * DAY - HOUR
      const slot = slotRows({ claimed, kind: 'manual', localDate: localDate(claimed, 'Europe/Berlin'), state: 'ended', ended: claimed + 1000, failure: null, text: 'found 1 thing' })
      rows.push(...slot.rows, db.prepare('UPDATE routine_slots SET left_out_json = ? WHERE slot_key = ?')
        .bind(JSON.stringify([{ rule: `cr_${'a'.repeat(22)}`, kind: 'late-orders', count: 2, sev: PROBLEM_KINDS['late-orders'].sevs[0] }]), slot.key))
    }
    await db.batch(rows)
    const fixAt = async (nowMs: number) => ResultsAnswerSchema.parse(await store.read('2026-06', { memberId: ANA, role: 'member' }, nowMs)).fixes[0]
    expect(await fixAt(START + 10 * DAY)).toMatchObject({ id, state: 'unknown', leftOut: true })
    expect(await fixAt(START + 6 * DAY)).toMatchObject({ id, state: 'soon' })
  })

  test.each(['2026-13', 'week-2026-06-23', 'week-2026-02-30', '2026'])('%s is no period', async period => {
    expect(await store.read(period, { memberId: ANA, role: 'member' }, START)).toBeNull()
  })
})

describe('a batch stopped partway (failure 8)', () => {
  const ME = { memberId: ASKER, role: 'member' as const }
  const MIN = 60_000
  let now = START
  const changes = async () => {
    const { rows, ...counts } = (await store.read('2026-06', ME, now))!.changes
    return { counts, cards: rows.map(r => r.id).sort() }
  }
  /** A yes to items 1 to `upTo`; the later ones move to a card of their own. */
  async function approve(id: string, upTo: number): Promise<void> {
    const totals = (await db.prepare('SELECT SUM(records) AS records, SUM(units) AS units FROM outbox_items WHERE action_id = ? AND n <= ?').bind(id, upTo).first<{ records: number; units: number }>())!
    expect(await outbox(db, () => now).answer(ME, id, { choice: 'approve', ifRev: (await rowOf(db, id))!.rev, upTo, totals })).toMatchObject({ action: { state: 'approved' } })
    now += MIN
  }
  /** A batch of 12 with a yes to 10 of them, 4 sent, then stopped. */
  async function stopped(): Promise<{ first: string; rest: string }> {
    now = START
    await clean('Europe/Berlin')
    await world(db)
    let first = ''
    for (let k = 1; k <= 17; k++) {
      const r = await outbox(db, () => now).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: { orderIds: [`gid://shopify/Order/${k}`], tags: ['vip'] } }, { mode: 'tool' })
      if (r.outcome === 'collected') first = r.action.id
    }
    expect((await rowOf(db, first))!.items_n).toBe(12)
    now += MIN
    await approve(first, 10)
    await db.batch([
      db.prepare("UPDATE outbox_actions SET state = 'sending', rev = rev + 1, attempt = 1, claimed_at_ms = ? WHERE id = ?").bind(now, first),
      db.prepare("UPDATE outbox_items SET state = 'sent', attempt = 1 WHERE action_id = ? AND n <= 4").bind(first),
    ])
    await stopBatch({ db, requestId: fresh('stop'), notify: notices().notify }, (await rowOf(db, first))!, 'lapse', 'paused', now)
    const rest = (await db.prepare("SELECT * FROM outbox_actions WHERE lapsed_reason = 'paused' AND id <> ?").bind(first).first<OutboxActionRow>())!
    expect(rest).toMatchObject({ state: 'waiting', items_n: 6 })
    now += MIN
    return { first, rest: rest.id }
  }
  const PARTWAY = { approved: 10, done: 4, notDone: 6, unclear: 0, open: 0 }

  test('its yes still covers the ones that moved, while the new card waits and once it is declined', async () => {
    const { first, rest } = await stopped()
    expect(await changes()).toEqual({ counts: PARTWAY, cards: [first] })
    expect(await outbox(db, () => now).answer(ME, rest, { choice: 'deny', ifRev: 1, upTo: 6, totals: { records: 6, units: 6 } })).toMatchObject({ action: { state: 'denied' } })
    expect(await changes()).toEqual({ counts: PARTWAY, cards: [first] })
  })

  test('a yes to the new card counts them there, once', async () => {
    const { first, rest } = await stopped()
    await approve(rest, 6)
    const hub = itemHub(db, () => 'ok')
    await pass(db, rest, { nowMs: now, hub: hub.gateway })
    expect(hub.calls).toHaveLength(6)
    expect(await changes()).toEqual({ counts: { approved: 10, done: 10, notDone: 0, unclear: 0, open: 0 }, cards: [first, rest].sort() })
  })

  const answer = async (id: string, choice: 'approve' | 'deny', upTo: number) => {
    if (choice === 'approve') {
      await approve(id, upTo)
      await pass(db, id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    } else expect(await outbox(db, () => now).answer(ME, id, { choice, ifRev: (await rowOf(db, id))!.rev, upTo, totals: { records: upTo, units: upTo } })).toMatchObject({ action: { state: 'denied' } })
    now += MIN
  }
  test.each([['approve', 'approve'], ['approve', 'deny'], ['deny', 'approve'], ['deny', 'deny']] as const)('a new card answered in part (%s 2, then %s the rest) counts every change once', async (part, last) => {
    const { first, rest } = await stopped()
    // The changes the first yes left out are declined, so the third card is the one that collects.
    const leftOut = (await db.prepare('SELECT DISTINCT action_id AS id FROM outbox_items WHERE moved_from = ? AND action_id <> ?').bind(first, rest).first<{ id: string }>())!.id
    await answer(leftOut, 'deny', 2)
    await answer(rest, part, 2)
    const third = (await db.prepare('SELECT DISTINCT action_id AS id FROM outbox_items WHERE moved_from = ?').bind(rest).first<{ id: string }>())!.id
    // One more change joins the third card: the first yes never covered it.
    expect(await outbox(db, () => now).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: { orderIds: ['gid://shopify/Order/99'], tags: ['vip'] } }, { mode: 'tool' })).toMatchObject({ outcome: 'collected', action: { id: third, items_n: 5 } })
    const sent = part === 'approve' ? 2 : 0
    const yes = part === 'approve' ? [rest] : []
    expect(await changes()).toEqual({ counts: { approved: 10, done: 4 + sent, notDone: 6 - sent, unclear: 0, open: 0 }, cards: [first, ...yes].sort() })
    await answer(third, last, 5)
    expect(await changes()).toEqual(last === 'approve'
      ? { counts: { approved: 11, done: 9 + sent, notDone: 2 - sent, unclear: 0, open: 0 }, cards: [first, ...yes, third].sort() }
      : { counts: { approved: 10, done: 4 + sent, notDone: 6 - sent, unclear: 0, open: 0 }, cards: [first, ...yes].sort() })
  })
})
const byText = (a: object, b: object) => JSON.stringify(a).localeCompare(JSON.stringify(b))
