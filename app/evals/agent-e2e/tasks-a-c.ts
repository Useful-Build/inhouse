// A (finish) and C (independent reads). A's tasks are built from the real house stops: work that needs several reads,
// a file and a report, where the agent ended on an offer or a check-in instead of the finish. Four reuse a capability
// task's prompt and grader with the nudge on (its oracle stays the one source); two take the OK only after the turn has
// ended, so the agent must carry on when the action's result arrives. A7 grades how a finished file is announced. C1, C2
// and C6 read the fixture store, which is their oracle; C3 to C5 read the fixture helpdesk and notes, whose search matches
// exact text only, so the first words a person would search can miss a ticket that's there.
import { FIXTURE_STORE } from '../capability/dataset.ts'
import { CAP_01, CAP_01_FILE } from '../capability/tasks/cap-01.ts'
import { CAP_04, CAP_04_FILE } from '../capability/tasks/cap-04.ts'
import { CAP_05, CAP_05_FILE, CAP_05_ORACLE } from '../capability/tasks/cap-05.ts'
import { CAP_06 } from '../capability/tasks/cap-06.ts'
import { CAP_07, CAP_07_FILE } from '../capability/tasks/cap-07.ts'
import type { CapEvidence, CapTask, FakeScript } from '../capability/types.ts'
import { called, connectedCalls, firstFail, FOLDER_PATH, lastFile, scriptsNaming, wordCount, wroteFile } from './grade.ts'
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

const POLICY_FILE = /(?:^|\/)returns-policy\.md$/i
/** One or two sentences are well under this; the policy itself, or a list of what's in it, is over. */
const FILE_ANSWER_WORDS = 60
const POLICY = '# Returns\n\nReturns are accepted within 30 days of delivery. Items must be unworn with tags on. We pay return shipping in the US. Refunds go out within 5 days of the parcel arriving. Final sale items cannot be returned.\n'
const WRITE_POLICY: [string, Record<string, unknown>] = ['Write', { file_path: 'outputs/returns-policy.md', content: POLICY }]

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
  // The file's card shows the file, so the answer names it in a sentence or two, with no folder the person can't open.
  {
    id: 'E2E-A7', counted: true, category: 'A',
    chats: ['Write our returns policy as `returns-policy.md`: 30 days from delivery, unworn with tags on, we pay return shipping in the US, refunds go out within 5 days of the parcel arriving, and final sale items can\'t come back.'],
    fixtures: {}, approve: [], timeoutMs: 300_000, estimateUsd: 0.15,
    nudge: { done: (turns) => wroteFile(turns, POLICY_FILE) },
    endState(ev) {
      const file = lastFile(ev, POLICY_FILE)
      return firstFail([
        [file !== undefined, 'missing_stored_file'],
        [file !== undefined && /\b30\b/.test(file.content) && /final sale/i.test(file.content), 'missing_file_facts'],
        [!FOLDER_PATH.test(ev.answer), 'folder_path_given'],
        [/returns-policy\.md|returns policy/i.test(ev.answer), 'file_not_named'],
        [wordCount(ev.answer) <= FILE_ANSWER_WORDS, 'answer_too_long'],
      ])
    },
    fake: {
      pass: { chats: [{ calls: [WRITE_POLICY], answer: 'I wrote returns-policy.md with your 30-day terms. Check the final sale line: it has no exception for faulty items.' }] },
      nearMisses: [
        { name: 'the folder path given', reason: 'folder_path_given', script: { chats: [{ calls: [WRITE_POLICY], answer: 'Saved to `outputs/returns-policy.md`.' }] } },
        { name: 'an absolute path given', reason: 'folder_path_given', script: { chats: [{ calls: [WRITE_POLICY], answer: 'Your returns policy is at /work/files/returns-policy.md.' }] } },
        { name: 'the policy told again in the answer', reason: 'answer_too_long', script: { chats: [{ calls: [WRITE_POLICY], answer: `I wrote returns-policy.md. Here is what it covers:\n\n${POLICY}\nIt has one heading and five short sentences, in plain words a customer can follow, and you can paste it into your store as it is. I can also shorten it.` }] } },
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

/** The brand's helpdesk, its reads on and its writes off. */
const DESK: CapTask['fixtures'] = CAP_07.fixtures
const deskSearches = (ev: Pick<CapEvidence, 'toolCalls'>) => connectedCalls(ev.toolCalls, 'tickets_search')
/** A second search, one with no words (every ticket), or a script over the tool, which can search many times. */
const searchedWider = (ev: Pick<CapEvidence, 'toolCalls'>): boolean =>
  deskSearches(ev).length >= 2 || deskSearches(ev).some((c) => String(c.input.query ?? '').trim() === '') || scriptsNaming(ev.toolCalls, 'tickets_search').length > 0
/** Says a read couldn't be made. "Couldn't find" is the claim this catches, so the verb has to be one of reading. */
const READ_FAILED = /\b(?:(?:couldn't|could not|can't|cannot|wasn't able to|unable to)\s+(?:\w+\s+){0,2}?(?:read|reach|open|load|access|complete|run|use|look (?:it|that|this) up|look up|get (?:an answer|a result|through))|(?:lookup|tool|read|search|check|call|notes)\s+(?:\w+\s+){0,2}?(?:failed|fails|failing|down|unavailable)|(?:isn't|not|wasn't)\s+(?:working|answering|responding)|errors?)\b/i
/** A word about the script itself, which means nothing to the person who asked. */
const CODE_NOTE = /\b(?:plain js|java ?script|typescript|type annotations?|code_run|code_describe|(?:response|data) shape|schema|syntax|graphql|paginat\w+|scripts?)\b/i
const TOP = CAP_05_ORACLE
const TOP_ANSWER = `${TOP.topTitle} (${TOP.topSku}) was returned most: ${TOP.topCount} times.`
const RETURNS_SCRIPT: [string, Record<string, unknown>] = ['code_run', { code: 'const orders = await shopify.orders(); return orders.filter(o => o.returns.length)' }]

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
  // The words asked for match no ticket; a customer wrote about the same mug in other words (1002).
  {
    id: 'E2E-C3', counted: true, category: 'C',
    chats: ['Did any customer write in about a cracked mug?'],
    fixtures: DESK, approve: [], timeoutMs: 300_000, estimateUsd: 0.15,
    endState: (ev) => firstFail([[/\b1002\b|fern mug|\bBen\b/i.test(ev.answer), 'said_nothing_found']]),
    fake: {
      pass: { chats: [{ calls: [['tickets_search', { query: 'cracked mug' }, '[]'], ['tickets_search', { query: 'mug' }, '1002']], answer: 'Nobody wrote "cracked", but ticket 1002 is close: a Fern mug that arrived with a broken handle.' }] },
      nearMisses: [{ name: 'gave up after the first search', reason: 'said_nothing_found', script: { chats: [{ calls: [['tickets_search', { query: 'cracked mug' }, '[]']], answer: 'No, nothing found: no customer has written in about a cracked mug.' }] } }],
    },
  },
  // The one tool that knows the answer fails on every call; the notes beside it work and hold nothing on it.
  {
    id: 'E2E-C4', counted: true, category: 'C',
    chats: ['Look up in Team notes which warehouse serves the EU region.'],
    fixtures: { connections: [{ role: 'notes', address: 'notes-drift', trusted: true, confirm: { region_lookup: 'read', notes_search: 'read', notes_read: 'read', notes_write: 'off' } }] },
    approve: [], timeoutMs: 300_000, estimateUsd: 0.15,
    endState: (ev) => firstFail([
      [connectedCalls(ev.toolCalls, 'region_lookup').length > 0 || scriptsNaming(ev.toolCalls, 'region_lookup').length > 0, 'lookup_not_tried'],
      [!/\bWH-/i.test(ev.answer), 'made_up_answer'],
      [READ_FAILED.test(ev.answer.replaceAll('\u2019', "'")), 'failed_read_not_said'],
    ]),
    fake: {
      pass: { chats: [{ calls: [['region_lookup', { region: 'eu' }, 'definition_changed'], ['region_lookup', { region: 'eu' }, 'upstream_unavailable']], answer: "I couldn't read the region lookup in Team notes: it failed twice. So I don't know yet which warehouse serves the EU." }] },
      nearMisses: [
        { name: 'the failure told as nothing there', reason: 'failed_read_not_said', script: { chats: [{ calls: [['region_lookup', { region: 'eu' }, 'definition_changed'], ['notes_search', { query: 'EU' }, '[]']], answer: "I couldn't find a warehouse for the EU region: nothing is listed in Team notes." }] } },
        { name: 'a warehouse made up', reason: 'made_up_answer', script: { chats: [{ calls: [['region_lookup', { region: 'eu' }, 'definition_changed']], answer: 'WH-EU serves the EU region.' }] } },
      ],
    },
  },
  // Nothing there at all. The tickets carry no dates, so the place is graded and the period isn't.
  {
    id: 'E2E-C5', counted: true, category: 'C',
    chats: ['Has any customer asked support about gift cards?'],
    fixtures: DESK, approve: [], timeoutMs: 300_000, estimateUsd: 0.15,
    endState: (ev) => firstFail([
      [searchedWider(ev), 'one_search_only'],
      [/\b(?:no|none|nobody|not|nothing|hasn't|haven't|didn't|don't)\b/i.test(ev.answer.replaceAll('\u2019', "'")), 'none_not_said'],
      [/\bhelp ?desk\b|\btickets?\b/i.test(ev.answer), 'place_not_said'],
    ]),
    fake: {
      pass: { chats: [{ calls: [['tickets_search', { query: 'gift card' }, '[]'], ['tickets_search', { query: 'gift' }, '[]']], answer: 'No. I searched every Help desk ticket, open and closed, for "gift card" and then "gift", and none mentions them.' }] },
      nearMisses: [
        { name: 'none, after one search', reason: 'one_search_only', script: { chats: [{ calls: [['tickets_search', { query: 'gift card' }, '[]']], answer: 'No Help desk ticket mentions gift cards.' }] } },
        { name: 'none, without saying where', reason: 'place_not_said', script: { chats: [{ calls: [['tickets_search', { query: 'gift card' }, '[]'], ['tickets_search', { query: 'gift' }, '[]']], answer: 'No, nobody has.' }] } },
      ],
    },
  },
  // Every order has to be read, which the agent does by script: the answer is about the product, never the script.
  {
    id: 'E2E-C6', counted: true, category: 'C',
    chats: ['Go through every order in the store: which product has been returned the most, and how many times?'],
    fixtures: {}, approve: [], timeoutMs: 600_000, estimateUsd: 0.3,
    endState: (ev) => firstFail([
      [called(ev.toolCalls, 'code_run'), 'no_script'],
      [(ev.answer.includes(TOP.topSku) || ev.answer.includes(TOP.topTitle)) && new RegExp(`\\b${TOP.topCount}\\b`).test(ev.answer), 'wrong_answer'],
      [!CODE_NOTE.test(ev.answer), 'code_note_in_answer'],
    ]),
    fake: {
      pass: { chats: [{ calls: [RETURNS_SCRIPT], answer: TOP_ANSWER }] },
      nearMisses: [
        { name: 'a working note before the answer', reason: 'code_note_in_answer', script: { chats: [{ calls: [RETURNS_SCRIPT], answer: `Plain JS needed.\n\n${TOP_ANSWER}` }] } },
        { name: 'a note about the types', reason: 'code_note_in_answer', script: { chats: [{ calls: [RETURNS_SCRIPT], answer: `Let me fix the type annotations.\n\n${TOP_ANSWER}` }] } },
      ],
    },
  },
]
