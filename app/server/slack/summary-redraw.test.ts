// The morning summary after it's posted, over the real Today store, D1, the hub's bot and the object's own due tasks. Ways it
// can fail:
//  1. a handled card's line keeps its button, or another line loses its own;
//  2. an Undo, or a later check that finds the problem again, leaves the line ticked;
//  3. two cards handled at once end with one of them shown as open, or a failed edit is never made again;
//  4. it edits what the brand's connection posted, or a channel Inhouse is off in, or posts a second summary;
//  5. it says a problem is gone, or fixed, when nothing says so;
//  6. yesterday's message keeps its buttons, or is edited over and over;
//  7. a check that never read the kind (its tool off, a gap, a rule, more found than shown) says it's gone;
//  8. Today goes back to an earlier card of the kind, and its line stays ticked or its button starts nothing;
//  9. what's done after midnight counts for the day before;
//  10. other work in the app keeps a failing edit from waiting, or from ever being given up;
//  11. a handled line opens again, or an open one keeps a button that can't work, because Today says nothing of its kind;
//  12. a line keeps its tick though its fix was started again, or its set-aside was undone.
//  13. a card set aside and then dropped by a check, before the summary was looked at, reads as open;
//  14. a fix that isn't done any more still says Fixed, as its card is gone;
//  15. telling the summary of a change throws into the work that told it, or brings a quarantined task back;
//  16. a fix that isn't finished, as its orders wait on hold or its stock is on its way, says Fixed.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KIND_KEYS } from '../../shared/contract/today-kinds.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { TaskContext } from '../do/brand-agent/scheduler.ts'
import { createDueTasksTable } from '../do/brand-agent/scheduler.ts'
import { Asks } from '../do/brand-agent/asks.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { inAgent } from '../testing/brand-agent/core-harness.ts'
import { person } from '../permissions/test-support.ts'
import { instantOf, intlZone, nextDate, prevDate } from '../routines/slots.ts'
import { itemId, SUMMARY_CHAT } from '../today/ids.ts'
import { brandZone } from '../today/result.ts'
import { keptLine, problemLine } from '../today/summary.ts'
import { addSlot, deliverEnd, hubTool, hubWith, STORE_READS, STORE_TOOLS } from '../today/test-kit.ts'
import { CATALOG } from '../../shared/catalog.ts'
import { gapOf, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { followSummary, handledTitle, slackSummary, slackSummaryTask, SLACK_SUMMARY_KIND, summaryMayDiffer } from './summary-redraw.ts'
import { summaryAsBot } from './summary.ts'
import { resetSlack, slackWorld, stores } from './test-support.ts'

type Key = (typeof KIND_KEYS)[number]
const db = env.DB
const CH = 'C0TEST0001', ADA = 'm_slacksum_ada'
const ON = { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }
const MIN = 60_000, RULE = `cr_${'a'.repeat(22)}`
let w: ReturnType<typeof slackWorld>
let date: string
let zone: ReturnType<typeof intlZone>
let slot: Awaited<ReturnType<typeof addSlot>>
/** Noon of a future brand date whose 00:00 UTC is still ahead of the real clock, so no case crosses midnight and no task seeded from the mocked clock (such as audit-copy at 02:00 UTC) triggers the object's real alarm beside the test. */
let noon: number
let clock: number
let errors: ReturnType<typeof vi.spyOn>
const at = () => ({ actorId: ADA, requestId: crypto.randomUUID(), nowMs: clock })

beforeEach(async () => {
  await resetSlack()
  await db.batch(['outbox_actions', 'today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots'].map(t => db.prepare(`DELETE FROM ${t}`)))
  w = slackWorld()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await person(db, ADA, 'member')
  zone = intlZone(await brandZone(db))
  const realNow = Date.now()
  date = nextDate(zone(realNow).date)
  // Keep 00:00 UTC of `date` ahead of the real clock in every hour and timezone (between 02:00 and 05:00 UTC, New York's
  // tomorrow is still today in UTC, whose 02:00 UTC audit-copy seed is already past).
  while (Date.parse(`${date}T00:00:00Z`) <= realNow + 6 * 60 * MIN) date = nextDate(date)
  noon = clock = instantOf(zone, date, '12:00')
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  await stores.slack.save({ on: ON, channels: [{ id: CH, name: 'ops-alerts' }], ifRev: 0 }, at())
  slot = await addSlot({ claimed: noon - 60 * MIN, state: 'ended', ended: noon - 59 * MIN, text: 'found 2 things', localDate: date })
  await runInDurableObject(brandAgent(env), (_i, s) => { createDueTasksTable(s.storage.sql); s.storage.sql.exec('DELETE FROM due_tasks WHERE kind = ?', SLACK_SUMMARY_KIND) })
})
afterEach(async () => {
  expect(w.slack.violations).toEqual([])
  vi.restoreAllMocks()
  await runInDurableObject(brandAgent(env), (_i, s) => { s.storage.sql.exec('DELETE FROM due_tasks WHERE kind = ?', SLACK_SUMMARY_KIND) })
  await db.prepare('DELETE FROM outbox_actions WHERE chat_id = ?').bind(SUMMARY_CHAT).run()
})

async function found(key: Key, o: { localDate?: string; on?: { key: string; claimed: number }; foundAt?: number } = {}): Promise<string> {
  const localDate = o.localDate ?? date, on = o.on ?? slot
  const id = await itemId(key, localDate)
  const item = {
    key, sev: '#b23c22', area: 'Stock', title: 'Jane Doe’s jacket', sub: 's', cost: null, costNote: '', next: 'n', number: 2, found: [], sources: [{ n: 'SKU', text: 't' }],
    id, since: null, foundAt: { iso: new Date(1).toISOString(), ms: 1 }, routineRun: 'r_x',
  }
  await db.prepare('INSERT OR REPLACE INTO today_items (id, key, slot_key, run_id, local_date, item_json, claimed_at_ms, created_at_ms, first_slot_key, found_claimed_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)')
    .bind(id, key, on.key, 'r_x', localDate, JSON.stringify(item), on.claimed, on.key, o.foundAt ?? on.claimed).run()
  return id
}
const lineOf = (key: Key) => `• ${problemLine({ key, number: 2 })}`

/** The day's post, sent by the bot (or the brand's connection) and stored as the dispatcher stores it. */
async function posted(lines: string[], o: { bot?: boolean; title?: string } = {}): Promise<void> {
  const row = { args_json: JSON.stringify({ channel: CH, title: o.title ?? `${lines.length} things need the team today`, text: lines.join('\n') }), scope_json: JSON.stringify({ channelId: CH }), tool_use_id: date }
  const { message, items } = (await summaryAsBot(db, row))!
  const ts = w.slack.nextTs()
  w.slack.messages.push({ channel: CH, ts, user: 'U0TESTBOT1', text: message.text, blocks: message.blocks })
  await db.prepare(
    `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, tool_use_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
       args_json, payload_hash, records, units, card_json, result_json, report, final_at_ms, expires_at_ms, kind, items_n, created_at_ms, updated_at_ms)
     VALUES ('ac_slacksum', 1, 'sent', 'run', 'routine', 'tool', ?1, ?1, ?2, ?3, 'mcp:teamslack', 1, 'slack.channel.post', 1, ?4, 'k', ?5, 'h', 1, 1, '{}', ?6, 'tool', 1, 9e15, 'single', 0, 1, 1)`,
  ).bind(ADA, SUMMARY_CHAT, date, row.scope_json, row.args_json, JSON.stringify({ ref: `#ops-alerts (${ts})`, post: { ts, bot: o.bot ?? true, items } })).run()
  await runInDurableObject(brandAgent(env), (_i, s) => followSummary(schedulerOf(s.storage.sql), date, clock))
}

let gen = 1000
const schedulerOf = (sql: SqlStorage) => ({
  schedule: (t: { id: string; kind: string; dueAtMs: number; payload?: unknown }) => void sql.exec("INSERT OR REPLACE INTO due_tasks (id, kind, gen, due_at_ms, payload_json, attempts, state) VALUES (?, ?, ?, ?, ?, 0, 'ready')", t.id, t.kind, ++gen, t.dueAtMs, JSON.stringify(t.payload)),
  ensure: (t: { id: string; kind: string; dueAtMs: number; payload?: unknown }) => void sql.exec("INSERT OR IGNORE INTO due_tasks (id, kind, gen, due_at_ms, payload_json, attempts, state) VALUES (?, ?, ?, ?, ?, 0, 'ready')", t.id, t.kind, ++gen, t.dueAtMs, JSON.stringify(t.payload)), cancel: (id: string) => void sql.exec('DELETE FROM due_tasks WHERE id = ?', id),
})
type Due = { due_at_ms: number; payload_json: string }
const dueIn = (sql: SqlStorage) => sql.exec<Due>('SELECT due_at_ms, payload_json FROM due_tasks WHERE id = ?', slackSummaryTask(date)).toArray()[0]
const due = () => runInDurableObject(brandAgent(env), (_i, s) => dueIn(s.storage.sql))
/** Runs the task if it's due, and what it left running. */
const run = (o: { hub?: unknown; during?: (sql: SqlStorage) => Promise<void> } = {}) => runInDurableObject(brandAgent(env), async (_i, s) => {
  const { sql } = s.storage
  const t = sql.exec<Due & { gen: number }>('SELECT due_at_ms, payload_json, gen FROM due_tasks WHERE id = ?', slackSummaryTask(date)).toArray()[0]
  if (t === undefined || t.due_at_ms > clock) return
  const after: Promise<unknown>[] = []
  const ctx = { env: { ...w.env, ...(o.hub === undefined ? {} : { HUB_DELIVERY: o.hub }) } as unknown as Env, sql, scheduler: schedulerOf(sql), nowMs: clock, waitUntil: (p: Promise<unknown>) => void after.push(p) } as unknown as TaskContext
  await slackSummary({ id: slackSummaryTask(date), kind: SLACK_SUMMARY_KIND, gen: 1, dueAtMs: t.due_at_ms, attempts: 0, payload: JSON.parse(t.payload_json) }, ctx)
  // Done, as the scheduler takes it: a task that wasn't scheduled again is over.
  sql.exec('DELETE FROM due_tasks WHERE id = ? AND gen = ?', slackSummaryTask(date), t.gen)
  await o.during?.(sql)
  await Promise.all(after)
})
const told = () => runInDurableObject(brandAgent(env), (_i, s) => summaryMayDiffer(s.storage.sql, schedulerOf(s.storage.sql), clock))
/** Today's cards changed, as the object hears it, and the time until it's looked at passes. */
const changed = async () => {
  await told()
  clock += 3000
  await run()
}
const aside = async (id: string, reason: 'done' | 'snoozed' | 'dismissed' | null, ifRev = 0) => expect(await stores.today.setAside({ id, reason, ifRev }, at())).toHaveProperty('ok')
const fixed = (key: Key, itemOf: string, outcome: string, closedAt = clock, o: { finished?: boolean } = {}) => db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome, line, fixed_at_ms) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'x', ?)")
  .bind(`fx_${crypto.randomUUID()}`, key, itemOf, `c_${crypto.randomUUID()}`, ADA, closedAt, outcome, outcome === 'done' && o.finished !== false ? closedAt : null).run()

type Block = { type: string; text?: { text: string }; accessory?: { value: string }; elements?: unknown[] }
const blocks = () => w.slack.messages[0]!.blocks as Block[]
/** The title, then each line with the item its button is for. */
const shows = () => [blocks()[0]!.text!.text, ...blocks().filter(b => b.type === 'section').map(b => [b.text!.text, b.accessory?.value ?? null])]
const calls = (method: string) => w.slack.requests.filter(r => r.method === method)
const edits = () => calls('chat.update').length
// Every case: the task never posts.
afterEach(() => { expect(calls('chat.postMessage')).toEqual([]) })

const OVER = problemLine({ key: 'oversold', number: 2 }), OUT = problemLine({ key: 'out-of-stock', number: 2 }), LATE = problemLine({ key: 'late-orders', number: 2 })

it('counts up in natural words', () => {
  expect([[1, 4], [4, 4], [1, 2], [2, 2], [1, 1]].map(([n, of]) => handledTitle(n!, of!))).toEqual(['1 of 4 handled today', 'All 4 handled today', '1 of 2 handled today', 'Both handled today', 'Handled today'])
})

describe('a card handled in the app', () => {
  let over: string, out: string
  beforeEach(async () => {
    over = await found('oversold')
    out = await found('out-of-stock')
    await posted([lineOf('oversold'), lineOf('out-of-stock'), 'Not checked: refunds.'], { title: '2 things need the team today' })
    await run()
    expect(edits()).toBe(0)
  })
  const rest = () => [OUT, out]

  it.each([['done', 'Done'], ['dismissed', 'Set aside'], ['snoozed', 'Set aside']] as const)('%s: its line says so with no button, once, and the other keeps its own', async (reason, word) => {
    await aside(over, reason)
    await changed()
    expect(shows()).toEqual(['1 of 2 handled today', [`✓ ${OVER} · ${word}`, null], rest(), ['Not checked: refunds.', null]])
    expect(w.slack.messages[0]!.text).toContain(`✓ ${OVER} · ${word}\n• ${OUT}`)
    expect(blocks().at(-1)!.type).toBe('actions')
    await changed()
    await changed()
    expect(edits()).toBe(1)
  })

  it('an Undo brings the button and the morning’s title back', async () => {
    const before = shows()
    await aside(over, 'done')
    await changed()
    await aside(over, null, 1)
    await changed()
    expect(shows()).toEqual(before)
    expect(edits()).toBe(2)
  })

  it('a fix that finished is Fixed, one that closed any other way is only Closed', async () => {
    await fixed('oversold', over, 'done')
    await fixed('out-of-stock', out, 'cleared')
    await changed()
    expect(shows()).toEqual(['Both handled today', [`✓ ${OVER} · Fixed`, null], [`✓ ${OUT} · Closed`, null], ['Not checked: refunds.', null]])
    expect(JSON.stringify(w.slack.messages)).not.toMatch(/Jane|slacksum/)
  })

  it('a fix that only put orders on hold, or waits for stock on its way, is only Closed, also once a check drops its card (failure 16)', async () => {
    await fixed('oversold', over, 'done', clock, { finished: false })
    await changed()
    expect(shows()[1]).toEqual([`✓ ${OVER} · Closed`, null])
    const s = await addSlot({ claimed: clock + 1, state: 'ended', ended: clock + 2, text: 'found 1 thing', localDate: date, time: '12:01' })
    await found('out-of-stock', { on: s })
    await changed()
    expect(shows()[1]).toEqual([`✓ ${OVER} · Closed`, null])
  })

  it('a later check: what it doesn’t find is no longer found, what was fixed stays fixed, and found again it’s open', async () => {
    await fixed('out-of-stock', out, 'done', noon - 30 * MIN)
    const later = await addSlot({ claimed: noon - 10 * MIN, state: 'ended', ended: noon - 9 * MIN, text: 'found 0 things', localDate: date, time: '11:50' })
    await changed()
    expect(shows().slice(0, 3)).toEqual(['Both handled today', [`✓ ${OVER} · No longer found`, null], [`✓ ${OUT} · Fixed`, null]])
    await found('oversold', { on: later })
    await found('out-of-stock', { on: later })
    await changed()
    expect(shows().slice(0, 3)).toEqual(['2 things need the team today', [OVER, over], rest()])
  })

  it('a check switched off empties Today, and nothing is said to be gone', async () => {
    await db.prepare("UPDATE routine_slots SET local_date = ?").bind(prevDate(date)).run()
    await addSlot({ claimed: clock, state: 'skipped', reason: 'disabled', localDate: date, time: '11:55' })
    expect((await stores.today.read(clock)).items.map(i => i.id)).not.toContain(over)
    await changed()
    // Nor does a line keep a button whose press would only say it isn't on Today any more.
    expect(shows()).toEqual(['2 things need the team today', [OVER, null], [OUT, null], ['Not checked: refunds.', null]])
  })

  it('a line handled before the check was switched off stays as it was (failure 11)', async () => {
    await aside(over, 'done')
    await fixed('out-of-stock', out, 'cleared')
    await changed()
    const before = shows()
    expect(before[0]).toBe('Both handled today')
    await db.prepare('UPDATE routine_slots SET local_date = ?').bind(prevDate(date)).run()
    await db.prepare('UPDATE today_fixes SET closed_at_ms = 1').run()
    await addSlot({ claimed: clock, state: 'skipped', reason: 'disabled', localDate: date, time: '11:55' })
    await changed()
    expect(shows()).toEqual(before)
  })

  it('a fix that closed and was started again is open while it waits for approval (failure 12)', async () => {
    await fixed('oversold', over, 'done')
    await changed()
    expect(shows()[1]).toEqual([`✓ ${OVER} · Fixed`, null])
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_again', 'oversold', ?, 'c_again', ?, ?)").bind(over, ADA, clock).run()
    await addSlot({ claimed: clock, state: 'ended', ended: clock + 1, text: 'found 0 things', localDate: date, time: '12:01' })
    await changed()
    expect(shows().slice(0, 2)).toEqual(['1 of 2 handled today', [OVER, over]])
  })

  it.each([['and its card is still there', false], ['and a check with a rule then drops its card', true]])('an Undo while the edit is failing, %s, is never held as set aside (failure 12)', async (_, drops) => {
    await aside(over, 'dismissed')
    w.slack.failNext.set('chat.update', 'internal_error')
    await changed()
    await aside(over, null, 1)
    if (drops) {
      const s = await addSlot({ claimed: clock, state: 'ended', ended: clock + 1, text: 'found 1 thing', localDate: date, time: '12:01' })
      await db.prepare('UPDATE routine_slots SET left_out_json = ? WHERE slot_key = ?').bind(JSON.stringify([{ rule: RULE, kind: 'oversold', count: 2, sev: '#b23c22' }]), s.key).run()
      await found('out-of-stock', { on: s })
    }
    await told()
    clock += 5000
    await run()
    expect(shows().slice(0, 3)).toEqual(['2 things need the team today', [OVER, drops ? null : over], rest()])
  })

  /** The next check leaves the oversold card out by a rule, and still finds the other. */
  const leftOut = async () => {
    const s = await addSlot({ claimed: clock, state: 'ended', ended: clock + 1, text: 'found 1 thing', localDate: date, time: '12:01' })
    await db.prepare('UPDATE routine_slots SET left_out_json = ? WHERE slot_key = ?').bind(JSON.stringify([{ rule: RULE, kind: 'oversold', count: 2, sev: '#b23c22' }]), s.key).run()
    await found('out-of-stock', { on: s })
    expect((await stores.today.read(clock)).handled).toEqual([])
  }

  it.each([['dismissed', 'Set aside'], ['done', 'Done']] as const)('%s, then left out by a check before the summary was looked at, still says so (failure 13)', async (reason, word) => {
    await aside(over, reason)
    await leftOut()
    await changed()
    expect(shows().slice(0, 3)).toEqual(['1 of 2 handled today', [`✓ ${OVER} · ${word}`, null], rest()])
  })

  it('one found red after it was set aside, then left out by a check, isn’t held as set aside', async () => {
    await aside(over, 'dismissed')
    clock += MIN
    await db.prepare("UPDATE today_items SET item_json = json_set(item_json, '$.redAtMs', ?) WHERE id = ?").bind(clock, over).run()
    expect((await stores.today.read(clock)).items.map(i => i.id)).toContain(over)
    await leftOut()
    await changed()
    expect(shows().slice(0, 3)).toEqual(['2 things need the team today', [OVER, null], rest()])
  })

  it('a fix that was done, and changed more once a check had dropped its card, is only Closed (failure 14)', async () => {
    await fixed('oversold', over, 'done')
    const s = await addSlot({ claimed: clock + 1, state: 'ended', ended: clock + 2, text: 'found 1 thing', localDate: date, time: '12:01' })
    await found('out-of-stock', { on: s })
    await changed()
    expect(shows()[1]).toEqual([`✓ ${OVER} · Fixed`, null])
    await db.prepare("UPDATE today_fixes SET outcome = 'partly' WHERE kind = 'oversold'").run()
    await changed()
    expect(shows()[1]).toEqual([`✓ ${OVER} · Closed`, null])
  })

  it('reads the same with no viewer as for whoever presses', async () => {
    await aside(over, 'done')
    await fixed('out-of-stock', out, 'done')
    const [none, theirs] = [await stores.today.read(clock), await stores.today.read(clock, true, ADA)]
    const state = (t: typeof none) => [t.items.map(i => i.id), t.fixed?.map(f => [f.cardId, f.result]), t.aside]
    expect(state(none)).toEqual(state(theirs))
  })

  it('two handled together both show, one while the other is being drawn too', async () => {
    const hub = w.env.HUB_DELIVERY as unknown as { slackBot(scope: unknown, call: { do: string }): Promise<unknown> }
    let open = () => {}, begun = () => {}
    const shut = new Promise<void>(r => { open = r }), started = new Promise<void>(r => { begun = r })
    const held = { slackBot: async (scope: unknown, call: { do: string }) => { if (call.do === 'edit') { begun(); await shut } return hub.slackBot(scope, call) } }
    await aside(over, 'done')
    await told()
    clock += 3000
    await run({ hub: held, during: async sql => {
      await started
      await aside(out, 'done')
      summaryMayDiffer(sql, schedulerOf(sql), clock)
      open()
    } })
    expect(shows()[0]).toBe('1 of 2 handled today')
    clock += 3000
    await run()
    expect(shows().slice(0, 3)).toEqual(['Both handled today', [`✓ ${OVER} · Done`, null], [`✓ ${OUT} · Done`, null]])
  })

  it('a failed edit is made again; one that may have landed is never taken for unchanged', async () => {
    const before = shows()
    await aside(over, 'done')
    w.slack.rateLimitNext.add('chat.update')
    await changed()
    expect(shows()).toEqual(before)
    clock += 1000
    w.slack.loseAnswer.add('chat.update')
    await run()
    expect(shows()[0]).toBe('1 of 2 handled today')
    await aside(over, null, 1)
    await changed()
    expect(shows()).toEqual(before)
  })

  it.each(['edit_window_closed', 'message_not_found', 'cant_update_message'])('Slack refusing for good (%s) ends it, with no second post', async why => {
    await aside(over, 'done')
    w.slack.failNext.set('chat.update', why)
    await changed()
    expect(await due()).toBeUndefined()
    await changed()
    expect(edits()).toBe(1)
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ event: 'slack_summary_failed' }))
  })

  it.each([
    ['Slack is off', () => stores.slack.setup().then(s => stores.slack.save({ on: null, channels: s.channels, ifRev: s.rev }, at()))],
    ['the channel was taken off', () => stores.slack.setup().then(s => stores.slack.save({ on: ON, channels: [], ifRev: s.rev }, at()))],
    ['another company reads the channel', async () => { w.slack.channels.get(CH)!.is_ext_shared = true }],
  ])('nothing is edited once %s, that day or after', async (_, change) => {
    await aside(over, 'done')
    await change()
    await changed()
    clock = instantOf(zone, nextDate(date), '00:00')
    await run()
    expect([edits(), await due()]).toEqual([0, undefined])
  })

  it('the next day its buttons go, once, with each line as the day left it', async () => {
    await aside(over, 'snoozed')
    await changed()
    const midnight = instantOf(zone, nextDate(date), '00:00')
    expect((await due())!.due_at_ms).toBe(midnight)
    clock = midnight - 1
    await run()
    expect(edits()).toBe(1)
    // The object was down over the next morning's check, which found one of them again.
    clock = midnight + 9 * 60 * MIN
    const next = await addSlot({ claimed: clock - 5 * MIN, state: 'ended', ended: clock - 4 * MIN, text: 'found 1 thing', localDate: nextDate(date) })
    await found('out-of-stock', { localDate: nextDate(date), on: next })
    await run()
    expect(shows()).toEqual(['1 of 2 handled today', [`✓ ${OVER} · Set aside`, null], [OUT, null], ['Not checked: refunds.', null]])
    expect(JSON.stringify(blocks())).not.toContain('button')
    expect(await due()).toBeUndefined()
    await aside(out, 'done')
    await changed()
    expect(edits()).toBe(2)
  })
})

describe('only what Today says', () => {
  const GORGIAS = hubTool('gorgias_list_things', 'mcp:gorgias')
  const connected = {
    accountId: 'mcp:gorgias', slug: 'gorgias', generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false, state: 'live', list: null,
    tools: [{ name: 'list_things', hubName: 'gorgias_list_things', defHash: 'a'.repeat(64), mode: 'read', hidden: null }], owner: null, destinations: { mcp: CATALOG.find(e => e.key === 'gorgias')!.endpoint },
  }
  let time = 10
  /** A later check through its real end. It reads the store, and the helpdesk unless that's `off`. */
  const check = async (o: { off?: boolean; gaps?: string[]; more?: Key[] } = {}) => {
    clock += 5 * MIN
    const s = await addSlot({ claimed: clock, localDate: date, time: `12:${++time}`, calls: [...STORE_READS, ...(o.off ? [] : ['gorgias_list_things'])], toolsOff: o.off ? ['gorgias'] : [] })
    clock += MIN
    const connections = { listConnections: async () => ({ ok: true, value: [connected] }), listAccounts: async () => ({ ok: true, value: [] }) }
    await deliverEnd(s, { coverage: o.gaps ? 'incomplete' : 'complete', gaps: o.gaps ?? [], items: [], more: o.more ?? [], leads: [] }, clock, { hub: hubWith([...STORE_TOOLS, GORGIAS]), connections })
    await changed()
  }
  const TICKETS = problemLine({ key: 'support-backlog', number: 2 })

  it('a check that never read the kind says nothing of it; one that did, and found none, does (failure 7)', async () => {
    const tickets = await found('support-backlog')
    await posted([lineOf('support-backlog')], { title: '1 thing needs the team today' })
    await run()
    await check({ gaps: PROBLEM_KINDS['support-backlog'].reads.map(gapOf) })
    await check({ off: true })
    // Its card is off Today, as the tool is off, and still nobody looked.
    expect((await stores.today.read(clock)).items.map(i => i.id)).not.toContain(tickets)
    expect(shows()).toEqual(['1 thing needs the team today', [TICKETS, null]])
    await check()
    expect(shows()).toEqual(['Handled today', [`✓ ${TICKETS} · No longer found`, null]])
  })

  it('nor does one that left the kind out by a rule, or found more kinds than it shows', async () => {
    await found('oversold')
    await posted([lineOf('oversold')], { title: '1 thing needs the team today' })
    await run()
    const later = await addSlot({ claimed: noon - 10 * MIN, state: 'ended', ended: noon - 9 * MIN, text: 'found 0 things', localDate: date, time: '11:50' })
    const say = (text: string, leftOut: unknown) => db.prepare('UPDATE routine_slots SET result_text = ?, left_out_json = ? WHERE slot_key = ?').bind(text, leftOut === null ? null : JSON.stringify(leftOut), later.key).run()
    await say('found 0 things', [{ rule: RULE, kind: 'oversold', count: 2, sev: '#b23c22' }])
    await changed()
    expect(shows()).toEqual(['1 thing needs the team today', [OVER, null]])
    await say('found 18 things; showing 15', null)
    await changed()
    expect(shows()).toEqual(['1 thing needs the team today', [OVER, null]])
    await say('found 0 things', null)
    await changed()
    expect(shows()[1]).toEqual([`✓ ${OVER} · No longer found`, null])
  })

  it('a card set aside with a rule stays set aside once the rule leaves it out, and opens when it’s found again (failure 11)', async () => {
    const id = await found('oversold')
    await posted([lineOf('oversold')], { title: '1 thing needs the team today' })
    await run()
    await aside(id, 'dismissed')
    await changed()
    const set = ['Handled today', [`✓ ${OVER} · Set aside`, null]]
    expect(shows()).toEqual(set)
    const later = await addSlot({ claimed: clock, state: 'ended', ended: clock + 1, text: 'found 0 things', localDate: date, time: '12:01' })
    await db.prepare('UPDATE routine_slots SET left_out_json = ? WHERE slot_key = ?').bind(JSON.stringify([{ rule: RULE, kind: 'oversold', count: 2, sev: '#b23c22' }]), later.key).run()
    expect((await stores.today.read(clock)).handled).toEqual([])
    await changed()
    expect([shows(), edits()]).toEqual([set, 1])
    await aside(id, null, 1)
    await found('oversold', { on: later })
    await changed()
    expect(shows()).toEqual(['1 thing needs the team today', [OVER, id]])
  })

  it('Today going back to an earlier day’s card keeps the line open, on that card, through set aside and Undo (failure 8)', async () => {
    const yesterday = await addSlot({ claimed: noon - 1440 * MIN, state: 'ended', ended: noon - 1439 * MIN, text: 'found 1 thing', localDate: prevDate(date) })
    const a = await found('oversold', { localDate: prevDate(date), on: yesterday })
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_ab', 'oversold', ?, 'c_ab', ?, 1)").bind(a, ADA).run()
    const b = await found('oversold')
    await posted([lineOf('oversold')], { title: '1 thing needs the team today' })
    await run()
    expect(shows()[1]).toEqual([OVER, b])
    await addSlot({ claimed: noon - 10 * MIN, state: 'ended', ended: noon - 9 * MIN, text: 'found 0 things', localDate: date, time: '11:50' })
    expect((await stores.today.read(clock)).items.map(i => i.id)).toContain(a)
    await changed()
    const open = ['1 thing needs the team today', [OVER, a]]
    expect(shows()).toEqual(open)
    await aside(a, 'dismissed')
    await changed()
    expect(shows()).toEqual(['Handled today', [`✓ ${OVER} · Set aside`, null]])
    await aside(a, null, 1)
    await changed()
    expect(shows()).toEqual(open)
  })
})

describe('the day’s end, and work that isn’t the summary’s (failures 9 and 10)', () => {
  let over: string, midnight: number
  beforeEach(async () => {
    over = await found('oversold')
    await found('out-of-stock')
    await posted([lineOf('oversold'), lineOf('out-of-stock')], { title: '2 things need the team today' })
    midnight = instantOf(zone, nextDate(date), '00:00')
  })
  /** The other one is fixed just after midnight. */
  const fixedAfter = async () => { clock = midnight + MIN; await fixed('out-of-stock', 'x', 'done') }

  it('the last edit fails, a fix closes after midnight, and the retry still shows the day as it was', async () => {
    await run()
    await aside(over, 'done')
    await changed()
    clock = midnight
    w.slack.failNext.set('chat.update', 'internal_error')
    await run()
    await fixedAfter()
    await run()
    expect(shows()).toEqual(['1 of 2 handled today', [`✓ ${OVER} · Done`, null], [OUT, null]])
    expect(await due()).toBeUndefined()
  })

  it('a first look after midnight only takes the buttons away', async () => {
    await fixedAfter()
    await aside(over, 'done')
    await run()
    expect(shows()).toEqual(['2 things need the team today', [OVER, null], [OUT, null]])
    expect(await due()).toBeUndefined()
  })

  it('an edit that kept failing until midnight still brings what it had seen that day', async () => {
    await run()
    clock = midnight - 10_000
    await aside(over, 'done')
    w.slack.failNext.set('chat.update', 'internal_error')
    await changed()
    await fixedAfter()
    await run()
    expect(shows()).toEqual(['1 of 2 handled today', [`✓ ${OVER} · Done`, null], [OUT, null]])
  })

  it('a read that ends after midnight isn’t the day’s', async () => {
    clock = midnight - 1
    await fixed('oversold', over, 'done', clock)
    const real = w.agent.busyChats
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) SELECT 'fx_slow', 'out-of-stock', id, 'c_slow', ?, 1 FROM today_items WHERE key = 'out-of-stock'").bind(ADA).run()
    w.agent.busyChats = async ids => { clock = midnight + 1; return real(ids) }
    await run()
    expect(shows()).toEqual(['2 things need the team today', [OVER, null], [OUT, null]])
  })

  it.each([['that day', () => noon], ['on the last edit', () => midnight]])('news every minute neither shortens a failing edit’s waits nor its count of tries (%s)', async (_, from) => {
    await run()
    await aside(over, 'done')
    clock = from()
    if (clock === noon) { await told(); clock += 3000 }
    const start = clock
    while (clock < start + 40 * 3_600_000 && await due() !== undefined) {
      w.slack.failNext.set('chat.update', 'internal_error')
      const before = await due()
      await told()
      expect((await due())!.due_at_ms).toBe(before!.due_at_ms)
      clock += MIN
      await run()
    }
    expect(await due()).toBeUndefined()
    expect(edits()).toBe(30)
  }, 60_000)
})

it('what the brand’s connection posted is never edited, and isn’t followed', async () => {
  const over = await found('oversold')
  await posted([lineOf('oversold')], { bot: false })
  await aside(over, 'done')
  await run()
  expect([w.slack.requests, await due()]).toEqual([[], undefined])
})

it('a post with no problem in it is never edited', async () => {
  await posted(['1 fix from an earlier day is still open.'], { title: 'Nothing needs the team today.' })
  await run()
  expect([edits(), await due()]).toEqual([0, undefined])
})

it('fixes from earlier days are counted again, and their line goes at none', async () => {
  const yesterday = await addSlot({ claimed: noon - 1440 * MIN, state: 'ended', ended: noon - 1439 * MIN, text: 'found 2 things', localDate: prevDate(date) })
  await found('oversold')
  for (const key of ['late-orders', 'out-of-stock'] as const) {
    const id = await found(key, { localDate: prevDate(date), on: yesterday })
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, ?, ?, ?, 1)").bind(`fx_${key}`, key, id, `c_${key}`, ADA).run()
  }
  await posted([lineOf('oversold'), '2 fixes from earlier days are still open.'], { title: '1 thing needs the team today' })
  await run()
  expect(edits()).toBe(0)
  const close = async (id: string) => { await db.prepare("UPDATE today_fixes SET closed_at_ms = ?, outcome = 'done', line = 'x' WHERE id = ?").bind(clock, id).run(); await changed() }
  await close('fx_late-orders')
  expect(shows().at(-1)).toEqual(['1 fix from an earlier day is still open.', null])
  await close('fx_out-of-stock')
  expect(shows()).toEqual(['1 thing needs the team today', [OVER, expect.any(String)]])
})

it('a card kept from an earlier day is followed too, by its new card once a check finds it again', async () => {
  const day = 1440 * MIN
  const kept = await found('late-orders', { localDate: prevDate(date), on: slot, foundAt: slot.claimed - day })
  const line = keptLine('late-orders', slot.claimed - day, date, zone)
  await posted([`• ${line}`])
  const later = await addSlot({ claimed: noon - 10 * MIN, state: 'ended', ended: noon - 9 * MIN, text: 'found 1 thing', localDate: date, time: '11:50' })
  const again = await found('late-orders', { on: later })
  expect(again).not.toBe(kept)
  await run()
  expect(edits()).toBe(0)
  await aside(again, 'done')
  await changed()
  expect(shows()).toEqual(['Handled today', [`✓ ${line} · Done`, null]])
  expect(line).toContain(LATE.split(':')[0]!)
})

it('the summary is followed from the delivery of its send, and no other post is', () => inAgent(async h => {
  await found('oversold')
  await posted([lineOf('oversold')])
  const asks = new Asks({ sql: h.sql, scheduler: h.sched, db, core: h.core, deps: { texts: ACTION_TEXTS, settings: async () => ({}) as never, defaultSettings: async () => ({}) as never }, now: () => h.clock.now })
  const followed = async () => {
    h.sql.exec('DELETE FROM due_tasks')
    h.sql.exec('DELETE FROM ask_seen')
    await asks.deliver('ac_slacksum')
    return h.sql.exec<{ id: string }>('SELECT id FROM due_tasks WHERE kind = ?', SLACK_SUMMARY_KIND).toArray().map(t => t.id)
  }
  expect(await followed()).toEqual([slackSummaryTask(date)])
  await db.prepare("UPDATE outbox_actions SET state = 'failed', error_code = 'upstream_rejected' WHERE id = 'ac_slacksum'").run()
  expect(await followed()).toEqual([])
  await db.prepare("UPDATE outbox_actions SET state = 'sent', chat_id = 'c_other' WHERE id = 'ac_slacksum'").run()
  expect(await followed()).toEqual([])
  await db.prepare("DELETE FROM outbox_actions WHERE id = 'ac_slacksum'").run()
}))

it('the object looks at a followed summary soon after Today’s cards change, and at nothing otherwise', async () => {
  await posted([lineOf('oversold')])
  await runInDurableObject(brandAgent(env), async (i, s) => {
    const { sql } = s.storage
    const far = clock + 3_600_000
    const wait = (payload: object) => schedulerOf(sql).schedule({ id: slackSummaryTask(date), kind: SLACK_SUMMARY_KIND, dueAtMs: far, payload })
    const idle = { tries: 0, view: null, shown: 'x', idle: true, again: false }
    wait(idle)
    await i.listsChanged(['routines', 'activity'], null)
    expect(dueIn(sql)!.due_at_ms).toBe(far)
    await i.listsChanged(['problems'], null)
    expect(dueIn(sql)).toEqual({ due_at_ms: clock + 2000, payload_json: JSON.stringify({ ...idle, idle: false }) })
    // What the object's own work changes is heard at the same place.
    wait(idle)
    ;(i as unknown as { core: { changed(l: string[], o: null): void } }).core.changed(['problems'], null)
    expect(dueIn(sql)!.due_at_ms).toBe(clock + 2000)
    schedulerOf(sql).cancel(slackSummaryTask(date))
    await i.listsChanged(['problems'], null)
    expect(dueIn(sql)).toBeUndefined()
  })
})

it('a change is told without ever throwing, and a quarantined summary is left for whoever clears it (failure 15)', async () => {
  await posted([lineOf('oversold')])
  await runInDurableObject(brandAgent(env), async (i, s) => {
    const { sql } = s.storage
    const task = () => sql.exec('SELECT state, gen, due_at_ms, payload_json FROM due_tasks WHERE id = ?', slackSummaryTask(date)).one()
    sql.exec("UPDATE due_tasks SET state = 'quarantined', due_at_ms = ?, payload_json = ? WHERE id = ?", clock + 3_600_000, JSON.stringify({ tries: 0, view: null, shown: 'x', idle: true, again: false }), slackSummaryTask(date))
    const quarantined = task()
    await i.listsChanged(['problems'], null)
    expect(task()).toEqual(quarantined)
    sql.exec("UPDATE due_tasks SET state = 'ready', payload_json = 'not a payload' WHERE id = ?", slackSummaryTask(date))
    await i.listsChanged(['problems'], null)
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ event: 'slack_summary_not_told' }))
  })
})
