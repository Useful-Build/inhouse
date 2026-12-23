// The demo's Results: one list of invented records, and every number on the page counted from it, as the server counts its
// own (server/results/). Its own chunk, loaded when Results is first read. Days count from the demo's Monday, November 16:
// October is -46 to -16, last week -7 to -1, the week before -14 to -8.
import type { ResultsAnswer, ResultsChange, ResultsFix, ResultsFound } from '../../shared/contract/results'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds'
import type { ProblemKey } from '../../shared/contract/today-kinds'
import { demoAt, demoDateOf } from './demo-clock'
import { sampleRuns } from './data'
import { ME_ID, MORNING_CHECK, memberIdOf } from './mock-data'

const DANA = memberIdOf('dana')
type Ended = 'held' | 'back' | 'unknown'
/** A problem: its kind, title, the days it was found from and to, and the fix that closed it: the day, how many changes, and what became of it. */
interface Rec { kind: ProblemKey; title: string; from: number; to?: number; open?: true; fix?: [day: number, changes: number, became: Ended | 'soon'] }
const RECORDS: readonly Rec[] = [
  // October
  { kind: 'late-orders', title: '3 paid orders still not shipped', from: -46, to: -44, fix: [-44, 3, 'held'] },
  { kind: 'low-stock', title: 'Trail Shell Jacket, M, runs out in 5 days', from: -45, fix: [-45, 1, 'held'] },
  { kind: 'oversold', title: 'Camp Mug, Slate, is oversold by 4', from: -43, fix: [-43, 1, 'held'] },
  { kind: 'returns-not-restocked', title: '6 returned items never went back into stock', from: -41, to: -40, fix: [-40, 6, 'held'] },
  { kind: 'unpaid-orders', title: '2 orders waiting on payment', from: -39, to: -37 },
  { kind: 'late-orders', title: 'Orders to Alaska kept waiting', from: -37, to: -36, fix: [-36, 4, 'back'] },
  { kind: 'refund-spike', title: 'Refunds doubled on the Trail Shell', from: -35 },
  { kind: 'oversold', title: 'Summit Fleece, S, is oversold by 2', from: -33, fix: [-33, 1, 'back'] },
  { kind: 'late-orders', title: '2 orders waiting on a split shipment', from: -31, to: -30, fix: [-30, 2, 'held'] },
  { kind: 'low-stock', title: 'Ridge 30L Pack, Slate, runs out in 6 days', from: -29 },
  { kind: 'open-returns', title: '2 returns with no progress', from: -27, to: -25, fix: [-25, 2, 'held'] },
  { kind: 'returns-not-restocked', title: '3 returned items never went back into stock', from: -23, to: -22, fix: [-22, 3, 'unknown'] },
  { kind: 'late-orders', title: '4 orders held for an address check', from: -21, to: -20, fix: [-20, 4, 'held'] },
  { kind: 'oversold', title: 'Day Pack, Moss, is oversold by 1', from: -18, fix: [-18, 1, 'held'] },
  // The first week of November and the one after
  { kind: 'late-orders', title: '2 paid orders still not shipped', from: -14, to: -13, fix: [-13, 2, 'held'] },
  { kind: 'returns-not-restocked', title: '4 returned items never went back into stock', from: -13, to: -12, fix: [-12, 4, 'held'] },
  { kind: 'oversold', title: 'Trail Socks, L, are oversold by 3', from: -12, fix: [-12, 1, 'back'] },
  { kind: 'unpaid-orders', title: '1 order waiting on payment', from: -11, to: -10 },
  { kind: 'open-returns', title: '3 returns with no progress', from: -10, to: -9, fix: [-9, 3, 'held'] },
  { kind: 'late-orders', title: '3 orders stuck at the warehouse', from: -9, to: -8, fix: [-8, 3, 'held'] },
  // Last week
  { kind: 'low-stock', title: 'Wool Cap, Rust, runs out in 4 days', from: -7, to: -5, fix: [-5, 1, 'soon'] },
  { kind: 'oversold', title: 'Trail Socks, L, are oversold by 2', from: -7, fix: [-6, 1, 'soon'] },
  { kind: 'late-orders', title: '2 orders waiting for a label', from: -6, to: -5, fix: [-5, 2, 'soon'] },
  { kind: 'returns-not-restocked', title: '2 returned items never went back into stock', from: -5, to: -4, fix: [-4, 2, 'soon'] },
  { kind: 'refund-spike', title: 'Refunds doubled on the Canvas Day Pack', from: -4 },
  { kind: 'open-returns', title: '1 return with no progress', from: -3, open: true },
]
/** Changes someone said yes to outside a fix: what, the day, who said yes, the refund's amount in cents, and whether it failed. */
const OTHER: readonly { what: string; day: number; by: string; refund?: number; failed?: true }[] = [
  { what: 'Refund $210.00 on order 4603', day: -45, by: ME_ID, refund: 21000 }, { what: 'Refund $89.50 on order 4615', day: -41, by: ME_ID, refund: 8950 },
  { what: 'Refund $164.00 on order 4622', day: -34, by: DANA, refund: 16400 }, { what: 'Refund $48.00 on order 4641', day: -29, by: ME_ID, refund: 4800, failed: true },
  { what: 'Refund $142.00 on order 4648', day: -22, by: ME_ID, refund: 14200 }, { what: 'Refund $96.00 on order 4702', day: -12, by: ME_ID, refund: 9600 },
  { what: 'Refund $118.00 on order 4731', day: -6, by: DANA, refund: 11800 }, { what: 'Refund $74.00 on order 4744', day: -3, by: ME_ID, refund: 7400 },
]

const at = (day: number, time: string) => demoAt(`${day < 0 ? '' : '+'}${day}d ${time}`)
const dateOf = (day: number) => demoDateOf(at(day, '12:00'))
/** The approved change that fixes `n` records of a kind. */
const CHANGE: Partial<Record<ProblemKey, (n: number) => string>> = {
  'late-orders': n => `Ship ${n} orders`, 'low-stock': () => 'Make a purchase order for Kestrel Supply', oversold: () => 'Set the stock count to what the warehouse has',
  'returns-not-restocked': n => `Put ${n} returned items back into stock`, 'open-returns': n => `Close ${n} returns`,
}
/** The first check's day; one ran every morning since. */
const FIRST_DAY = -46

/** The morning check's sample run of a day, when the demo has one to open. */
function runOf(day: number) {
  const run = (sampleRuns['Morning check'] ?? []).find(r => r.chatId !== undefined && demoDateOf(r.at) === dateOf(day))
  return run === undefined ? {} : { run: { routineId: MORNING_CHECK, chatId: run.chatId! } }
}

const found = RECORDS.map((r, i): ResultsFound => ({
  id: `td_sample-${i}`, kind: r.kind, name: PROBLEM_KINDS[r.kind].name, title: r.title, sev: PROBLEM_KINDS[r.kind].sevs[0]!, first: dateOf(r.from), last: dateOf(r.to ?? r.from), open: r.open === true, ...runOf(r.from),
}))
const fixes = RECORDS.flatMap((r, i): (ResultsFix & { n: number })[] => (r.fix === undefined ? [] : [{
  id: `fx_sample-${i}`, kind: r.kind, name: PROBLEM_KINDS[r.kind].name, title: r.title, state: r.fix[2], closedAt: at(r.fix[0], '09:40'), dueAt: at(r.fix[0] + 7, '09:40'),
  line: r.fix[1] === 1 ? '1 change done.' : `All ${r.fix[1]} changes done.`, by: ME_ID, taskId: null, n: r.fix[1],
}]))
const id = (n: number) => `ac_sample${String(n).padStart(16, '0')}`
const changes: ResultsChange[] = [
  ...fixes.map((f, i) => ({ id: id(i), what: CHANGE[f.kind as ProblemKey]!(f.n), at: f.closedAt, by: f.by, approved: f.n, done: f.n, notDone: 0, unclear: 0, open: 0, taskId: null, money: [] })),
  ...OTHER.map((o, i) => ({
    id: id(100 + i), what: o.what, at: at(o.day, '14:10'), by: o.by, approved: 1, done: o.failed ? 0 : 1, notDone: o.failed ? 1 : 0, unclear: 0, open: 0, taskId: null,
    money: o.refund !== undefined && !o.failed ? [{ what: 'refunds' as const, currency: 'USD', count: 1, total: { minor: o.refund, currency: 'USD' } }] : [],
  })),
].sort((a, b) => b.at.ms - a.at.ms)

/** The period's first day and the day after its last. */
function daysOf(period: string): { from: string; to: string } {
  const [y, m, d] = period.replace('week-', '').split('-').map(Number) as [number, number, number?]
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
  return d === undefined ? { from: iso(Date.UTC(y, m - 1, 1)), to: iso(Date.UTC(y, m, 1)) } : { from: iso(Date.UTC(y, m - 1, d)), to: iso(Date.UTC(y, m - 1, d + 7)) }
}

/** `empty`: a scenario where nothing has been read yet. */
export function sampleResults(period: string, empty: boolean): ResultsAnswer {
  const days = daysOf(period)
  const inside = (date: string) => !empty && date >= days.from && date < days.to
  const rows = changes.filter(c => inside(demoDateOf(c.at)))
  const sum = (k: 'approved' | 'done' | 'notDone' | 'unclear' | 'open') => rows.reduce((n, r) => n + r[k], 0)
  const refunds = rows.flatMap(r => r.money)
  const checked = Array.from({ length: 1 - FIRST_DAY }, (_, i) => dateOf(FIRST_DAY + i)).filter(inside)
  return {
    period, ...days, firstMonth: empty ? null : dateOf(FIRST_DAY).slice(0, 7),
    checks: checked.length,
    found: found.filter(f => inside(f.first)).sort((a, b) => b.first.localeCompare(a.first)),
    changes: { approved: sum('approved'), done: sum('done'), notDone: sum('notDone'), unclear: sum('unclear'), open: sum('open'), rows },
    fixes: fixes.filter(f => inside(demoDateOf(f.closedAt))).map(({ n: _n, ...f }) => f).sort((a, b) => b.closedAt.ms - a.closedAt.ms),
    money: refunds.length === 0 ? [] : [{ what: 'refunds', total: { minor: refunds.reduce((n, m) => n + m.total!.minor, 0), currency: 'USD' }, count: refunds.length }],
  }
}
