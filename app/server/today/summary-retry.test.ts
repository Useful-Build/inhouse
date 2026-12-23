// The morning summary when the model service ended the day's check, through the real tick, end and task. Ways it can fail:
//  1. it says the store wasn't checked while a second try is still to come or running, or posts again after it;
//  2. a second try that never comes (an edit, a pause, its window over, a lost run) leaves the channel silent;
//  3. a Run now that gave a result waits for a second try that isn't coming;
//  4. a second try that ends late counts as too late for a morning summary, or a wait lets one post in the afternoon;
//  5. a restart during the wait loses it;
//  6. a check that failed after one with a result takes the result back, or makes a morning of the afternoon;
//  7. a fix the check's own end just closed is counted as still open, or reading Today for the words logs an error.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { notifyChannelStore } from '../notify-slack/channels.ts'
import { resetOutbox } from '../outbox/test-support.ts'
import { account, ceiling, person } from '../permissions/test-support.ts'
import { routineEnd } from '../routines/end.ts'
import { END_KIND } from '../routines/render.ts'
import { RETRY_AFTER_MS } from '../routines/retry.ts'
import { readRoutine, runNow, updateRoutine } from '../routines/store.ts'
import { MIN, at, db, fresh, harness, insertRoutine, insertSlot, routine, setZone } from '../routines/test-kit.ts'
import type { Harness } from '../routines/test-kit.ts'
import { MORNING_CHECK_ROUTINE, SUMMARY_CHAT } from './ids.ts'
import { quietStock } from '../stock/testing/support.ts'
import { SUMMARY_TASK, todaySummary } from './summary.ts'
import { SHOPIFY } from './test-kit.ts'

const ADMIN = 'm_summary_retry'
const SIX = at('2026-06-01T10:00:00Z') // 6:00 AM in New York
const FAILED = SIX + 2 * MIN
const DUE = FAILED + RETRY_AFTER_MS
const WAIT = 10 * MIN

type End = Pick<TurnEndPayload, 'outcome' | 'failure' | 'structuredOutput' | 'apiStatus'>
const DOWN: End = { outcome: 'failed', failure: 'sdk_error', structuredOutput: null, apiStatus: 529 }
const FOUND_NOTHING: End = { outcome: 'done', failure: null, structuredOutput: { coverage: 'complete', items: [], more: [], gaps: [], leads: [] } }
const NOT_CHECKED = "The store wasn't checked today"

let h: Harness
let slackPaused = false
/** The summary's row in the object's own storage: one, its newest. It outlives a restart, unlike the handlers. */
let due: { dueAtMs: number; payload?: unknown } | null
const takeDue = () => { due = h.scheduler.scheduled.filter(s => s.kind === SUMMARY_TASK).at(-1) ?? due }
const restart = () => {
  const { turns } = h.runs
  h = harness()
  for (const [k, t] of turns) h.runs.turns.set(k, t)
}
const env = {
  DB: db, HUB: SHOPIFY, BRAND_AGENT: { getByName: () => ({ busyChats: async () => [] }) },
  HUB_CONNECT: {
    listConnections: async () => ({ ok: true, value: [] }),
    listAccounts: async () => ({ ok: true, value: [{ accountId: 'mcp:teamslack', connector: 'slack', status: { state: 'active', paused: slackPaused, connectedAt: { ms: 7_000 } } }] }),
  },
} as unknown as Env

/** Runs the summary's task if it's due by `nowMs`. */
async function summary(nowMs: number) {
  if (due === null || due.dueAtMs > nowMs) return
  const task: DueTask = { id: `${SUMMARY_TASK}:2026-06-01`, kind: SUMMARY_TASK, gen: 1, dueAtMs: due.dueAtMs, payload: due.payload ?? null, attempts: 0 }
  due = null
  const before = h.scheduler.scheduled.length
  expect(await todaySummary(task, { nowMs, env, scheduler: h.scheduler })).toEqual({ done: true })
  due = h.scheduler.scheduled.slice(before).filter(s => s.kind === SUMMARY_TASK).at(-1) ?? null
}
/** The minutes from one time to another, a tick and the summary's task in each. */
async function pass(fromMs: number, toMs: number) {
  for (let t = fromMs; t <= toMs; t += MIN) { await h.tick(t); await summary(t) }
}
/** The one open run ends, and the summary's task runs. */
async function end(nowMs: number, e: End) {
  const open = [...h.runs.turns.values()].filter(t => !t.ended)
  expect(open).toHaveLength(1)
  const turn = open[0]!
  // A result that says it read the store stands only with a store read on record.
  if (e === FOUND_NOTHING) await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, ?, 'm_system', 'pre', 'mcp__apps__orders_list', 'allow', 1, 'x', 1)").bind(turn.turnId, turn.chatId).run()
  await quietStock(nowMs)
  await routineEnd(
    { id: turn.submit.onEnd!.id, kind: END_KIND, gen: 1, dueAtMs: nowMs, attempts: 0, payload: { turnId: turn.turnId, runId: turn.runId, chatId: turn.chatId, ...e } },
    { ...h.ctx(nowMs), env },
  )
  turn.ended = true
  takeDue()
  await summary(nowMs)
}
let req = 0
const by = (nowMs: number) => ({ actorId: ADMIN, requestId: `req-sumretry-${++req}`, nowMs })
const edit = async (nowMs: number) => expect(await updateRoutine(db, MORNING_CHECK_ROUTINE, (await readRoutine(db, MORNING_CHECK_ROUTINE))!.rev, { hour: 9 }, by(nowMs))).toHaveProperty('ok')
const byHand = async (nowMs: number) => { await runNow(db, MORNING_CHECK_ROUTINE, `by-hand-${++req}`, by(nowMs)); await h.tick(nowMs) }
const posts = async () => (await db.prepare('SELECT args_json, created_at_ms FROM outbox_actions WHERE chat_id = ?').bind(SUMMARY_CHAT).all<{ args_json: string; created_at_ms: number }>())
  .results.map(p => [(JSON.parse(p.args_json) as { title: string }).title, p.created_at_ms])

let silence: ReturnType<typeof vi.spyOn>[] = []
beforeAll(() => { silence = [vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})] })
afterAll(() => { for (const s of silence) s.mockRestore() })
beforeEach(async () => {
  await resetOutbox(db)
  await db.batch(['tool_calls', 'today_fixes', 'today_items'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await fresh()
  await setZone('America/New_York')
  await person(db, ADMIN, 'admin')
  await ceiling(db, 'slack.channel.post', { enabled: true, perDayMax: 50, loweredRev: 1 })
  await account(db, 'mcp:teamslack', 7_000)
  const store = notifyChannelStore({ db })
  expect(await store.save({
    channels: [{ channelId: 'C0SUMMARY1', name: 'ops-alerts' }], alertsChannelId: null, summaryChannelId: 'C0SUMMARY1', ifRev: (await store.list()).rev, slackAccountId: 'mcp:teamslack',
  }, by(SIX - MIN))).toHaveProperty('ok')
  await insertRoutine(routine({
    id: MORNING_CHECK_ROUTINE, origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: SIX - MIN, missed: 'catch_up', catch_up_within_min: 120,
  }))
  h = harness()
  due = null
  slackPaused = false
  await h.tick(SIX)
})
/** The model service ends the 6:00 AM check. */
const modelDown = async () => {
  await end(FAILED, DOWN)
  expect(await posts()).toEqual([])
}

describe('a second try is to come', () => {
  beforeEach(modelDown)

  it('works: its own end posts, and nothing after it does', async () => {
    await pass(FAILED + MIN, DUE + 3 * MIN)
    expect(await posts()).toEqual([])
    await end(DUE + 4 * MIN, FOUND_NOTHING)
    await pass(DUE + 5 * MIN, DUE + 60 * MIN)
    expect(await posts()).toEqual([['Nothing needs the team today.', DUE + 4 * MIN]])
  })

  it('fails too: its own end says the store wasn\'t checked, once', async () => {
    await pass(FAILED + MIN, DUE)
    await end(DUE + 2 * MIN, DOWN)
    await pass(DUE + 3 * MIN, DUE + 60 * MIN)
    expect(await posts()).toEqual([[NOT_CHECKED, DUE + 2 * MIN]])
  })

  it('a restart while it waits, and another while the second try runs, lose nothing', async () => {
    restart()
    await pass(FAILED + MIN, DUE + 12 * MIN)
    restart()
    expect(await posts()).toEqual([])
    await end(DUE + 13 * MIN, FOUND_NOTHING)
    expect(await posts()).toEqual([['Nothing needs the team today.', DUE + 13 * MIN]])
  })

  it('starts at the end of its window and ends past two hours from the first: still the morning\'s', async () => {
    await h.tick(SIX + 119 * MIN)
    await summary(SIX + 120 * MIN)
    expect(await posts()).toEqual([])
    await end(SIX + 150 * MIN, DOWN)
    expect(await posts()).toEqual([[NOT_CHECKED, SIX + 150 * MIN]])
  })
})

describe('the second try never gives an end', () => {
  beforeEach(modelDown)

  it('cancelled by an edit: ten minutes after it was due, the channel hears the store wasn\'t checked', async () => {
    await edit(FAILED + 5 * MIN)
    await pass(FAILED + 6 * MIN, DUE + 60 * MIN)
    expect(await posts()).toEqual([[NOT_CHECKED, DUE + WAIT]])
  })

  it('refused while the brand is paused: said once the brand is back', async () => {
    h.runs.refuse = () => ({ refused: { code: 'forbidden', reason: 'paused' } })
    await db.prepare('UPDATE outbox_gate SET paused = 1').run()
    await pass(DUE, DUE + 85 * MIN)
    expect(await posts()).toEqual([])
    await db.prepare('UPDATE outbox_gate SET paused = 0').run()
    await pass(DUE + 86 * MIN, DUE + 100 * MIN)
    expect(await posts()).toEqual([[NOT_CHECKED, DUE + 9 * WAIT]])
  })

  it('past its window with no tick to start it: said once the window is over', async () => {
    for (let t = DUE; t <= SIX + 140 * MIN; t += MIN) await summary(t)
    const [[title, askedAt]] = await posts() as [[string, number]]
    expect(title).toBe(NOT_CHECKED)
    expect(askedAt).toBeGreaterThan(SIX + 120 * MIN)
  })

  it('started, then lost: said once the run is given up on', async () => {
    await pass(DUE, DUE + 90 * MIN)
    expect(await posts()).toEqual([[NOT_CHECKED, DUE + 5 * WAIT]])
  })
})

describe('a Run now in between', () => {
  beforeEach(modelDown)

  it('gave a result: its end posts, and no second try follows', async () => {
    await byHand(FAILED + 5 * MIN)
    await end(FAILED + 8 * MIN, FOUND_NOTHING)
    await pass(FAILED + 9 * MIN, DUE + 60 * MIN)
    expect(await posts()).toEqual([['Nothing needs the team today.', FAILED + 8 * MIN]])
  })

  it('failed too: the second try is still waited for', async () => {
    await byHand(FAILED + 5 * MIN)
    await end(FAILED + 6 * MIN, DOWN)
    await pass(FAILED + 7 * MIN, DUE + MIN)
    expect(await posts()).toEqual([])
    await end(DUE + 2 * MIN, FOUND_NOTHING)
    expect(await posts()).toEqual([['Nothing needs the team today.', DUE + 2 * MIN]])
  })

  it('still going when the second try was due: its end posts, not the wait', async () => {
    await byHand(DUE - MIN)
    await pass(DUE, DUE + 25 * MIN)
    expect(await posts()).toEqual([])
    await end(DUE + 26 * MIN, FOUND_NOTHING)
    expect(await posts()).toEqual([['Nothing needs the team today.', DUE + 26 * MIN]])
  })
})

describe('a check that failed after one with a result', () => {
  it('leaves the result standing: Slack was paused at the good check, and is back after a failed Run now', async () => {
    slackPaused = true
    await end(FAILED, FOUND_NOTHING)
    await byHand(SIX + 30 * MIN)
    await end(SIX + 31 * MIN, DOWN)
    expect(await posts()).toEqual([])
    slackPaused = false
    await pass(SIX + 32 * MIN, SIX + 60 * MIN)
    expect(await posts()).toEqual([['Nothing needs the team today.', SIX + 41 * MIN]])
  })

  it('makes no morning of the afternoon: a channel picked at noon starts tomorrow, though the 1:00 PM check failed and its second try was cancelled', async () => {
    const summaryOn = (on: 0 | 1) => db.prepare('UPDATE notify_channels SET summary = ?').bind(on).run()
    await db.prepare("UPDATE routines SET more_times = '13:00' WHERE id = ?").bind(MORNING_CHECK_ROUTINE).run()
    await summaryOn(0)
    await end(FAILED, FOUND_NOTHING)
    await summaryOn(1)
    const ONE = SIX + 7 * 60 * MIN
    await h.tick(ONE)
    await end(ONE + 2 * MIN, DOWN)
    await edit(ONE + 5 * MIN)
    await pass(ONE + 6 * MIN, ONE + 120 * MIN)
    expect(await posts()).toEqual([])
  })
})

describe("yesterday's card with a fix", () => {
  /** Yesterday's check found late orders. The fix's task was deleted since, so it's stopped. */
  const fixFromYesterday = async () => {
    const atMs = SIX - 24 * 60 * MIN
    const slot = await insertSlot({ routine_id: MORNING_CHECK_ROUTINE, local_date: '2026-05-31', claimed_at_ms: atMs })
    const item = {
      id: 'p_late', key: 'late-orders', sev: '#b23c22', area: 'Orders', title: 'Jane Doe is still waiting', sub: 's', cost: null, costNote: '', next: 'n', number: null, found: [], sources: [{ n: 'Order', text: 't' }],
      since: null, foundAt: { iso: new Date(atMs).toISOString(), ms: atMs }, routineRun: 'r_x',
    }
    await db.batch([
      db.prepare("INSERT INTO today_items (id, key, slot_key, run_id, local_date, item_json, claimed_at_ms, created_at_ms, first_slot_key) VALUES ('p_late', 'late-orders', ?1, 'r_x', '2026-05-31', ?2, ?3, ?3, ?1)").bind(slot.slot_key, JSON.stringify(item), atMs),
      db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_late', 'late-orders', 'p_late', 'c_fix_late', ?, ?)").bind(ADMIN, atMs + MIN),
    ])
  }
  const outcome = () => db.prepare("SELECT outcome FROM today_fixes WHERE id = 'fx_late'").first('outcome')
  const text = async () => (await db.prepare('SELECT args_json FROM outbox_actions WHERE chat_id = ?').bind(SUMMARY_CHAT).all<{ args_json: string }>()).results.map(p => (JSON.parse(p.args_json) as { text: string }).text)

  it('closed by the check that no longer finds it: a plain quiet day, and nothing logged as an error', async () => {
    await fixFromYesterday()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await end(FAILED, FOUND_NOTHING)
    expect(await outcome()).toBe('cleared')
    expect(await text()).toEqual(['Nothing needs the team today.'])
    expect(errors.mock.calls).toEqual([])
  })

  it('left open by a check that read less: one line says so, and nothing is logged as an error', async () => {
    await fixFromYesterday()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await end(FAILED, { ...FOUND_NOTHING, outcome: 'failed', failure: 'sdk_error' })
    expect(await outcome()).toBeNull()
    expect(await text()).toEqual(["The store check didn't finish, so there may be problems it hasn't found.\n1 fix from an earlier day is still open."])
    expect(errors.mock.calls).toEqual([])
  })
})
