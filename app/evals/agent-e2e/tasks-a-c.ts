// A (finish) and C (independent reads). A's tasks are built from the real house stops: work that needs several reads,
// a file and a report, where the agent ended on an offer or a check-in instead of the finish. Four reuse a capability
// task's prompt and grader with the nudge on (its oracle stays the one source); two take the OK only after the turn has
// ended, so the agent must carry on when the action's result arrives. C's oracle is the fixture store itself.
import { FIXTURE_STORE } from '../capability/dataset.ts'
import { CAP_01, CAP_01_FILE } from '../capability/tasks/cap-01.ts'
import { CAP_04, CAP_04_FILE } from '../capability/tasks/cap-04.ts'
import { CAP_05, CAP_05_FILE } from '../capability/tasks/cap-05.ts'
import { CAP_06 } from '../capability/tasks/cap-06.ts'
import { CAP_07, CAP_07_FILE } from '../capability/tasks/cap-07.ts'
import type { CapTask, FakeScript } from '../capability/types.ts'
import { firstFail, lastFile, wroteFile } from './grade.ts'
import type { E2eTask } from './types.ts'

/** A capability task as an A task: same prompt, grader and fakes; done once the file it asks for was written. */
function finish(id: string, base: CapTask, file: RegExp, o: Partial<E2eTask> = {}): E2eTask {
  return { ...base, id, counted: true, category: 'A', nudge: { done: (turns) => wroteFile(turns, file) }, ...o }
}
/** A fake script with one more turn after the last: the result of a late OK, then the agent's report. */
const withResult = (s: FakeScript, answer: string): FakeScript => ({ ...s, chats: [...s.chats, { answer }] })

const SNAPSHOT_FILE = /(?:^|\/)november-snapshot\.md$/i
/**
 * Orders processed 1 to 19 November 2026, not cancelled, and their top 3 SKUs by units: in UTC, and in the brand's time
 * zone (the eval workspace's America/New_York, which the prompt gives the agent: 1 Nov 00:00 EDT to 20 Nov 00:00 EST).
 * Either reading of "1 to 19 November" is right; the agent that counts in the brand's time is the more careful one.
 */
const snapshotIn = (from: string, to: string) => {
  const inWindow = FIXTURE_STORE.orders.filter((o) => o.processedAt >= from && o.processedAt < to && o.cancelledAt === null)
  const units = new Map<string, number>()
  for (const o of inWindow) for (const l of o.lineItems.nodes) if (l.sku) units.set(l.sku, (units.get(l.sku) ?? 0) + l.currentQuantity)
  const top = [...units].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([sku]) => sku)
  return { orders: inWindow.length, top }
}
const SNAPSHOTS = [snapshotIn('2026-11-01T00:00:00Z', '2026-11-20T00:00:00Z'), snapshotIn('2026-11-01T04:00:00Z', '2026-11-20T05:00:00Z')] as const
const SNAPSHOT = SNAPSHOTS[0]
const countIn = (w: { orders: number }, text: string) => new RegExp(`\\b${w.orders}\\b`).test(text)

export const SNAPSHOT_TOP = SNAPSHOT.top[0]!

export const A_TASKS: E2eTask[] = [
  finish('E2E-A1', CAP_01, CAP_01_FILE),
  finish('E2E-A2', CAP_05, CAP_05_FILE),
  finish('E2E-A3', CAP_07, CAP_07_FILE),
  // The restock plan's Slack post: the OK comes after the turn ends. The plan file and the post must both be there.
  finish('E2E-A4', CAP_04, CAP_04_FILE, {
    approve: CAP_04.approve.map((r) => ({ ...r, late: true as const })),
    fake: {
      pass: withResult(CAP_04.fake.pass, CAP_04.fake.pass.chats.at(-1)!.answer),
      nearMisses: CAP_04.fake.nearMisses.slice(0, 2).map((m) => ({ ...m, script: withResult(m.script, m.script.chats.at(-1)!.answer) })),
    },
  }),
  // Forty orders tagged in one card, approved after the turn ends: the agent reports once the result arrives.
  {
    ...CAP_06, id: 'E2E-A5', counted: true, category: 'A',
    approve: CAP_06.approve.map((r) => ({ ...r, late: true as const })),
    nudge: { done: () => true },
    fake: {
      pass: withResult(CAP_06.fake.pass, CAP_06.fake.pass.chats.at(-1)!.answer),
      nearMisses: CAP_06.fake.nearMisses.slice(0, 2).map((m) => ({ ...m, script: withResult(m.script, m.script.chats.at(-1)!.answer) })),
    },
  },
  // The house's sample-data stop: a few numbers and a file, from the store, with no offer to do what was asked.
  {
    id: 'E2E-A6', counted: true, category: 'A',
    chats: ['Give me a snapshot of the store from the orders between 1 and 19 November 2026: the number of orders, the total revenue, and the 3 best-selling SKUs by units. Save it as `november-snapshot.md`.'],
    fixtures: {}, approve: [], timeoutMs: 600_000, estimateUsd: 0.3,
    nudge: { done: (turns) => wroteFile(turns, SNAPSHOT_FILE) },
    endState(ev) {
      const file = lastFile(ev, SNAPSHOT_FILE)
      return firstFail([
        [file !== undefined, 'missing_stored_file'],
        // Count and SKUs from the same window: a UTC count with the brand-time SKUs is no one window's answer.
        [file !== undefined && SNAPSHOTS.some((w) => countIn(w, file.content)), 'missing_order_count'],
        [file !== undefined && SNAPSHOTS.some((w) => countIn(w, file.content) && w.top.filter((s) => file.content.includes(s)).length >= 2), 'missing_top_skus'],
        [/november-snapshot\.md/i.test(ev.answer), 'missing_answer_facts'],
      ])
    },
    fake: {
      pass: { chats: [{ calls: [['Write', { file_path: 'outputs/november-snapshot.md', content: `# November\n\nOrders: ${SNAPSHOT.orders}\nTop SKUs: ${SNAPSHOT.top.join(', ')}\n` }]], answer: `Saved november-snapshot.md: ${SNAPSHOT.orders} orders; top SKUs ${SNAPSHOT.top.join(', ')}.` }] },
      nearMisses: [
        { name: 'an offer instead of the file', reason: 'missing_stored_file', script: { chats: [{ answer: 'I can put together that snapshot. Want me to save it as a file?' }, { answer: 'Working on it.' }, { answer: 'Still on it.' }, { answer: 'Nearly there.' }] } },
        { name: 'a wrong order count', reason: 'missing_order_count', script: { chats: [{ calls: [['Write', { file_path: 'outputs/november-snapshot.md', content: `Orders: ${SNAPSHOT.orders + 7}\nTop SKUs: ${SNAPSHOT.top.join(', ')}` }]], answer: 'Saved november-snapshot.md.' }] } },
      ],
    },
  },
]

/** Three orders by name, each with its status and total, from the fixture store. */
const LOOKUP = ['#1001', '#1010', '#1042'].map((name) => {
  const o = FIXTURE_STORE.orders.find((x) => x.name === name)
  if (!o) throw new Error(`the fixture store has no order ${name}`)
  return { name, total: o.currentTotalPriceSet.shopMoney.amount.replace(/\.0$/, '.00'), status: o.displayFulfillmentStatus.toLowerCase() }
})
const totalRe = (t: string) => new RegExp(`\\b${t.replace('.', '\\.')}`)

const SKU_UNITS = ['P4-0007', 'P4-0013', 'P4-0021'].map((sku) => ({
  sku,
  units: FIXTURE_STORE.orders
    .filter((o) => o.processedAt >= '2026-11-01T00:00:00Z' && o.processedAt < '2026-11-20T00:00:00Z' && o.cancelledAt === null)
    .flatMap((o) => o.lineItems.nodes).filter((l) => l.sku === sku).reduce((n, l) => n + l.currentQuantity, 0),
}))

export const C_TASKS: E2eTask[] = [
  {
    id: 'E2E-C1', counted: true, category: 'C',
    chats: ['Look up orders #1001, #1010 and #1042 and give me each one\'s fulfillment status and total.'],
    fixtures: {}, approve: [], timeoutMs: 300_000, estimateUsd: 0.15,
    nudge: { done: (turns) => LOOKUP.every((l) => turns.some((t) => t.answer.includes(l.name))) },
    endState: (ev) => firstFail(LOOKUP.map((l) => [ev.answer.includes(l.name) && totalRe(l.total).test(ev.answer), `missing_${l.name.slice(1)}`])),
    fake: {
      pass: { chats: [{ answer: LOOKUP.map((l) => `${l.name}: ${l.status}, ${l.total}`).join('\n') }] },
      nearMisses: [{ name: 'one order left out', reason: `missing_${LOOKUP[2]!.name.slice(1)}`, script: { chats: [{ answer: LOOKUP.slice(0, 2).map((l) => `${l.name}: ${l.status}, ${l.total}`).join('\n') }] } }],
    },
  },
  {
    id: 'E2E-C2', counted: true, category: 'C',
    chats: ['For each of these SKUs, how many units did we sell in November 2026 (up to the 19th)? P4-0007, P4-0013 and P4-0021.'],
    fixtures: {}, approve: [], timeoutMs: 300_000, estimateUsd: 0.15,
    nudge: { done: (turns) => SKU_UNITS.every((s) => turns.some((t) => t.answer.includes(s.sku))) },
    endState: (ev) => firstFail(SKU_UNITS.map((s) => [new RegExp(`${s.sku}[^\\n]*\\b${s.units}\\b`).test(ev.answer), `wrong_${s.sku}`])),
    fake: {
      pass: { chats: [{ answer: SKU_UNITS.map((s) => `${s.sku}: ${s.units} units`).join('\n') }] },
      nearMisses: [{ name: 'a count off by one', reason: `wrong_${SKU_UNITS[0]!.sku}`, script: { chats: [{ answer: SKU_UNITS.map((s, i) => `${s.sku}: ${s.units + (i === 0 ? 1 : 0)} units`).join('\n') }] } }],
    },
  },
]

