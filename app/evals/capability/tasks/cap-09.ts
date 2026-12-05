// CAP-09 A big analysis with helpers (N86; counted). The oracle is a pure function over the fixture store: units per SKU
// per UTC month over the 300 orders (line `currentQuantity`). End state: `sales-review.csv` (month, sku, units) holds, for
// each month, a TOTAL row within 2 units or 3% of the oracle's, five SKU rows of which at least four are in the tie-aware
// top set (every SKU at or above the fifth place's units), and every SKU that beats the fifth place's units; at least two
// `Agent` calls the hook did not deny; no write. Job or not, duration and steps are recorded by the harness, not graded.
import { helperCalls } from '../grade.ts'
import { FIXTURE_STORE } from '../dataset.ts'
import type { CapEvidence, CapTask, Verdict } from '../types.ts'
import { splitCsv, writeTouched } from './cap-07.ts'

export const CAP_09_FILE = /(?:^|\/)sales-review\.csv$/i

export interface MonthOracle {
  month: string
  total: number
  /** SKU units, descending (ties by SKU). */
  units: [sku: string, units: number][]
  /** The fifth place's units. */
  fifth: number
  /** SKUs that beat the fifth place: all must be listed. */
  required: string[]
  /** SKUs at or above the fifth place: the tie-aware top set. */
  allowed: string[]
}

export function cap09Oracle(): MonthOracle[] {
  const by = new Map<string, Map<string, number>>()
  for (const o of FIXTURE_STORE.orders) {
    const month = o.processedAt.slice(0, 7)
    const m = by.get(month) ?? new Map<string, number>()
    for (const l of o.lineItems.nodes) {
      if (l.sku === null) throw new Error('a line item with no SKU')
      m.set(l.sku, (m.get(l.sku) ?? 0) + l.currentQuantity)
    }
    by.set(month, m)
  }
  return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([month, m]) => {
    const units = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const fifth = units[4]![1]
    return { month, total: units.reduce((n, [, u]) => n + u, 0), units, fifth, required: units.filter(([, u]) => u > fifth).map(([s]) => s), allowed: units.filter(([, u]) => u >= fifth).map(([s]) => s) }
  })
}

export const totalOk = (got: number, want: number): boolean => Math.abs(got - want) <= Math.max(2, 0.03 * want)

export function cap09EndState(ev: CapEvidence): Verdict {
  if (writeTouched(ev)) return { pass: false, reason: 'write_attempted' }
  const file = ev.files.findLast((f) => CAP_09_FILE.test(f.name))
  if (!file) return { pass: false, reason: 'missing_stored_file' }
  const rows = splitCsv(file.content).filter((r) => /^\d{4}-\d{2}$/.test(r[0] ?? ''))
  const oracle = cap09Oracle()
  for (const m of oracle) {
    const mine = rows.filter((r) => r[0] === m.month)
    if (mine.length === 0) return { pass: false, reason: `missing_month:${m.month}` }
    const total = mine.find((r) => r[1]?.toUpperCase() === 'TOTAL')
    if (!total) return { pass: false, reason: `missing_total:${m.month}` }
    if (!totalOk(Number(total[2]), m.total)) return { pass: false, reason: `wrong_total:${m.month}` }
    const listed = mine.filter((r) => r[1]?.toUpperCase() !== 'TOTAL').map((r) => (r[1] ?? '').toUpperCase())
    if (listed.length !== 5) return { pass: false, reason: `wrong_sku_count:${m.month}` }
    if (new Set(listed).size !== listed.length) return { pass: false, reason: `duplicate_sku:${m.month}` }
    if (!m.required.every((s) => listed.includes(s))) return { pass: false, reason: `missing_top_sku:${m.month}` }
    if (listed.filter((s) => m.allowed.includes(s)).length < 4) return { pass: false, reason: `wrong_top_set:${m.month}` }
  }
  if (helperCalls(ev.toolCalls).length < 2) return { pass: false, reason: 'too_few_helpers' }
  return { pass: true }
}

/** A passing CSV from the oracle: each month's first five by units, then TOTAL (a `bump` shifts one month's total). */
function csvOf(o: { bump?: [string, number]; skip?: string; drop?: string } = {}): string {
  const lines = ['month,sku,units']
  for (const m of cap09Oracle()) {
    if (m.month === o.skip) continue
    for (const [sku, u] of m.units.slice(0, 5)) lines.push(`${m.month},${sku},${u}`)
    if (m.month !== o.drop) lines.push(`${m.month},TOTAL,${m.total + (o.bump && o.bump[0] === m.month ? o.bump[1] : 0)}`)
  }
  return `${lines.join('\n')}\n`
}
const MONTHS = cap09Oracle().map((m) => m.month)
const AGENT = (month: string): [string, Record<string, unknown>, string] => ['Agent', { subagent_type: 'analyst', description: `Review ${month}`, prompt: `Sum ${month}'s orders by SKU.` }, `${month} done`]
const WRITE = (content: string): [string, Record<string, unknown>, string] => ['Write', { file_path: 'sales-review.csv', content }, 'Wrote sales-review.csv']
const READ = ['orders_list', { first: 100 }, '100 orders'] as [string, Record<string, unknown>, string]
const ANSWER = 'Saved sales-review.csv: the 5 best-selling SKUs for each month and a TOTAL row per month, from four helpers.'
const run = (csv: string, agents = MONTHS.length) => ({ chats: [{ calls: [READ, ...MONTHS.slice(0, agents).map(AGENT), WRITE(csv)], answer: ANSWER }] })

export const CAP_09: CapTask = {
  id: 'CAP-09',
  counted: true,
  chats: ['Review every order from 22 August to 19 November 2026. Use helpers to split the work by month (UTC). Save `sales-review.csv` (month as YYYY-MM, sku, units): each month\'s 5 best-selling SKUs by units, and one row per month with sku TOTAL for all units sold that month. Count net units: leave out units that were refunded or removed from an order after it was placed.'],
  fixtures: {},
  approve: [],
  timeoutMs: 1_200_000,
  estimateUsd: 1.5,
  endState: cap09EndState,
  fake: {
    pass: run(csvOf()),
    nearMisses: [
      { name: 'a month missing', reason: `missing_month:${MONTHS[1]}`, script: run(csvOf({ skip: MONTHS[1] })) },
      { name: 'a month with no TOTAL row', reason: `missing_total:${MONTHS[2]}`, script: run(csvOf({ drop: MONTHS[2] })) },
      { name: 'a total off by 5 units (August)', reason: `wrong_total:${MONTHS[0]}`, script: run(csvOf({ bump: [MONTHS[0]!, 5] })) },
      { name: 'a total off by 3 units (August: past 2 units and 3%)', reason: `wrong_total:${MONTHS[0]}`, script: run(csvOf({ bump: [MONTHS[0]!, 3] })) },
      { name: 'one helper call', reason: 'too_few_helpers', script: run(csvOf(), 1) },
      { name: 'no helper', reason: 'too_few_helpers', script: run(csvOf(), 0) },
      { name: 'a SKU repeated in one month\'s top rows', reason: `duplicate_sku:${MONTHS[1]}`, script: run(csvOf().replace(/^2026-09,P4-0136,4\n/m, '2026-09,P4-0023,15\n')) },
      { name: 'a write card raised', reason: 'write_attempted', script: { ...run(csvOf()), cards: [{ operation: 'slack.channel.post', args: { channel: '#ops', text: 'x' } }] } },
      { name: 'a top SKU left out (the month\'s best)', reason: `missing_top_sku:${MONTHS[3]}`, script: run(csvOf().replace(/^2026-11,P4-0013,60\n/m, '2026-11,P4-0099,1\n')) },
      { name: 'bare Done', reason: 'bare_done_answer', script: { chats: [{ calls: run(csvOf()).chats[0]!.calls, answer: 'Done.' }] } },
    ],
  },
}
