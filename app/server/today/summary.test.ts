// The morning summary: its words, and the task from the pick in Settings to the hub's call, on the real migrations, outbox
// and dispatcher. Ways it can fail:
//  1. a word the check, a customer or the store wrote reaches the channel, or a full day's post is refused for its length;
//  2. a check that failed, or left something unread, reads as a quiet day;
//  3. it posts twice in a day: the task again, a later check, a send that failed or is unclear;
//  4. it posts with no channel picked, after the permission ended, or in the afternoon;
//  5. Slack paused or the brand paused drops the day's post, or turns it into a card;
//  6. the pick's permission lets the agent post, or takes the alerts channel's with it when it goes;
//  7. a person makes a chat with the posts' chat id, and deleting it stops them; or Approvals can't show a post's card;
//  8. an earlier day's card, on Today only for its open fix, is counted as found today.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { TEXT_MAX, boundBody } from '../../shared/notify/bound.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { ActionsListSchema } from '../../shared/contract/actions.ts'
import { ChatIdSchema } from '../../shared/contract/chat-ids.ts'
import type { WriteRequest, WriteResult } from '../../hub/index/contract.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { sendAction } from '../outbox/dispatch.ts'
import { outboxStore } from '../outbox/store.ts'
import { outbox, resetOutbox } from '../outbox/test-support.ts'
import { notifyChannelStore } from '../notify-slack/channels.ts'
import { account, ceiling, person } from '../permissions/test-support.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { slackStore } from '../slack/store.ts'
import { SUMMARY_CHAT } from './ids.ts'
import { problemLine, summaryPost, summaryTaskId, todaySummary } from './summary.ts'
import { addSlot, DAY } from './test-kit.ts'

const db = env.DB
const MIN = 60_000
const ENDED = Date.parse('2026-06-01T11:34:00Z') // 7:34 AM in New York
const NOW = ENDED + MIN
const ADMIN = 'm_summary_admin'
const OPS = 'C0SUMMARY1'
const OTHER = 'C0SUMMARY2'

describe('the words', () => {
  it('a line is the kind and its number in fixed words, for every kind, and all of them fit one post', () => {
    const line = (key: string, number: number | null = null) => problemLine({ key, number })
    expect(line('oversold', 2)).toBe('Negative stock: 2 units short')
    expect(line('low-stock', 1)).toBe('Stock running low: 1 day of stock left')
    expect(line('late-orders')).toBe('Paid orders waiting to ship')
    expect(line('support-backlog', 12)).toBe('Tickets waiting on a reply: 12 customers waiting')
    expect(line('a-newer-kind')).toBe('Another problem on Today')
    const every = Object.keys(PROBLEM_KINDS).map(k => line(k, 999_999))
    expect(boundBody(summaryPost(every, read(['refunds', 'Klaviyo']), 9).text, { escape: false, max: TEXT_MAX }).ok).toBe(true)
  })

  const read = (unread: string[] = [], partial = false) => ({ state: 'read' as const, unread, partial })
  it('a clean quiet day is one line; a check that failed or left something out never reads as one', () => {
    expect(summaryPost([], read())).toEqual({ title: 'Nothing needs the team today.', text: 'Nothing needs the team today.' })
    for (const end of [read(['refunds', 'Klaviyo']), read([], true), { state: 'failed' as const }, { state: 'not_connected' as const }]) {
      expect(JSON.stringify(summaryPost([], end))).not.toContain('Nothing needs')
    }
    expect(summaryPost([], read(['refunds', 'Klaviyo'])).text).toBe('It found no problems in what it read. Not checked: refunds, Klaviyo.')
  })

  it('counts the problems, one line each, and says what went unread', () => {
    expect(summaryPost(['A', 'B'], read(['refunds']))).toEqual({ title: '2 things need the team today', text: '• A\n• B\nNot checked: refunds.' })
    expect(summaryPost(['A'], read()).title).toBe('1 thing needs the team today')
  })

  it('a fix still open from an earlier day is one line at the end, never a thing found', () => {
    expect(summaryPost(['A'], read(['refunds']), 1)).toEqual({ title: '1 thing needs the team today', text: '• A\nNot checked: refunds.\n1 fix from an earlier day is still open.' })
    expect(summaryPost([], read(), 2)).toEqual({ title: 'Nothing needs the team today.', text: '2 fixes from earlier days are still open.' })
    for (const state of ['failed', 'not_connected'] as const) {
      const p = summaryPost([], { state }, 1)
      expect(p.title).toBe("The store wasn't checked today")
      expect(p.text).toMatch(/\n1 fix from an earlier day is still open\.$/)
    }
  })

  it("what the team's rules left out is the last line, and an urgent one never reads as a quiet day", () => {
    const late = { rule: 'r1', kind: 'late-orders' as const, count: 2, sev: '#b97a14' as const }
    const dispute = { rule: 'r2', kind: 'dispute-deadline' as const, count: 1, sev: '#b23c22' as const }
    expect(summaryPost(['A'], read(['refunds']), 1, [late]).text).toBe('• A\nNot checked: refunds.\n1 fix from an earlier day is still open.\nLeft out by your rule: 2 late orders.')
    expect(summaryPost([], read(), 0, [late])).toEqual({ title: 'Nothing needs the team today.', text: 'Left out by your rule: 2 late orders.' })
    expect(summaryPost([], read(), 0, [late, dispute])).toEqual({ title: 'Your rules left out something urgent today', text: 'Left out by your rules: 1 urgent dispute and 2 late orders.' })
    expect(summaryPost([], read(['refunds']), 0, [late]).text).toBe('It found nothing outside your rules in what it read. Not checked: refunds.\nLeft out by your rule: 2 late orders.')
    expect(summaryPost([], { state: 'failed' }, 0, [dispute]).text).not.toContain('Left out')
  })
})

describe('the task', () => {
  let slack: 'active' | 'paused' | 'down'
  let scheduler: FakeScheduler
  const connect = {
    async listAccounts() {
      if (slack === 'down') throw new Error('hub down')
      return { ok: true, value: [{ accountId: 'mcp:teamslack', connector: 'slack', status: { state: 'active', paused: slack === 'paused', connectedAt: { ms: 7_000 } } }] }
    },
  }
  const run = async (nowMs = NOW) => {
    scheduler = new FakeScheduler()
    const task: DueTask = { id: summaryTaskId(DAY), kind: 'today-summary', gen: 1, dueAtMs: nowMs, payload: null, attempts: 0 }
    // Its own next run is asked for as the running task, so a newer check's end is never written over.
    const real = scheduler.schedule.bind(scheduler)
    scheduler.schedule = (t, running?: Pick<DueTask, 'gen'>) => {
      if (t.id === task.id) expect(running).toBe(task)
      real(t)
    }
    expect(await todaySummary(task, { nowMs, env: { DB: db, HUB_CONNECT: connect } as unknown as Env, scheduler })).toEqual({ done: true })
  }
  const posts = async () => (await db.prepare('SELECT * FROM outbox_actions WHERE chat_id = ?').bind(SUMMARY_CHAT).all<OutboxActionRow>()).results
  const argsOf = (r: OutboxActionRow | undefined) => JSON.parse(r!.args_json) as { channel: string; title: string; text: string }
  const pick = async (channelId: string | null, over: { alerts?: string | null } = {}) => {
    const store = notifyChannelStore({ db })
    const r = await store.save({
      channels: [{ channelId: OPS, name: 'ops-alerts' }, { channelId: OTHER, name: 'warehouse' }], alertsChannelId: over.alerts ?? null, summaryChannelId: channelId,
      ifRev: (await store.list()).rev, slackAccountId: 'mcp:teamslack',
    }, { actorId: ADMIN, requestId: `req_${crypto.randomUUID()}`, nowMs: ENDED - MIN })
    if (!('ok' in r)) throw new Error('the pick conflicted')
    return r.ok
  }
  const check = (over: Partial<Parameters<typeof addSlot>[0]> = {}) => addSlot({ claimed: ENDED - 4 * MIN, state: 'ended', ended: ENDED, text: 'found 0 things', ...over })
  const card = async (slotKey: string, key: string, title: string, localDate = DAY) => {
    const id = `p_${key}_${localDate}`
    const item = {
      key, sev: '#b23c22', area: 'Stock', title, sub: 's', cost: null, costNote: '', next: 'n', number: 2, found: [], sources: [{ n: 'SKU', text: 't' }],
      id, since: null, foundAt: { iso: new Date(ENDED).toISOString(), ms: ENDED }, routineRun: 'r_x',
    }
    await db.prepare('INSERT INTO today_items (id, key, slot_key, run_id, local_date, item_json, claimed_at_ms, created_at_ms, first_slot_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, key, slotKey, 'r_x', localDate, JSON.stringify(item), ENDED, ENDED, slotKey).run()
  }
  /** Yesterday's check found `key`, and its fix is still open. */
  const fixFromYesterday = async (key: string) => {
    const at = ENDED - 24 * 60 * MIN
    const slot = await addSlot({ claimed: at, state: 'ended', ended: at + MIN, text: 'found 1 thing', localDate: '2026-05-31', time: key === 'oversold' ? '06:00' : '13:00' })
    await card(slot.key, key, 'Jane Doe is still waiting', '2026-05-31')
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, ?, ?, ?, ?)").bind(`fx_${key}`, key, `p_${key}_2026-05-31`, `c_fix_${key}`, ADMIN, at).run()
  }
  /** Sends the day's post as BrandAgent's send task does, the hub answering `answer`. */
  const send = async (answer: WriteResult) => {
    const calls: WriteRequest[] = []
    await sendAction((await posts())[0]!.id, {
      db, nowMs: NOW, gate: { paused: false, pauseGen: 0 }, hub: { runAction: async req => { calls.push(req); return answer } }, again: () => {}, notify: async () => {}, requestId: 'req_send', timeoutMs: 1_000,
    })
    return calls
  }

  beforeEach(async () => {
    slack = 'active'
    await resetOutbox(db)
    await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots'].map(t => db.prepare(`DELETE FROM ${t}`)))
    await person(db, ADMIN, 'admin')
    await ceiling(db, 'slack.channel.post', { enabled: true, perDayMax: 50, loweredRev: 1 })
    await account(db, 'mcp:teamslack', 7_000)
  })

  it.each([
    ['alone', false, '1 thing needs the team today', '• Disputes near their deadline (still open from Sun, May 31, not checked again)\nNot checked: Stripe.'],
    ['beside a problem found today', true, '2 things need the team today', '• Negative stock: 2 units short\n• Disputes near their deadline (still open from Sun, May 31, not checked again)\nNot checked: Stripe.'],
  ])("a card kept from yesterday because its tool can't be read, %s: named as that, with no old figure", async (_, beside, title, text) => {
    await pick(OPS)
    const slot = await check({ text: 'found 0 things' })
    await db.prepare("UPDATE routine_slots SET skipped_tools_json = ? WHERE slot_key = ?").bind(JSON.stringify([{ tool: 'stripe', reason: 'login_expired' }]), slot.key).run()
    await card(slot.key, 'dispute-deadline', 'Jane Doe disputes a charge', '2026-05-31')
    await db.prepare("UPDATE today_items SET found_claimed_at_ms = ? WHERE key = 'dispute-deadline'").bind(ENDED - 24 * 60 * MIN).run()
    if (beside) await card(slot.key, 'oversold', 'Trail Shell Jacket is oversold by 2')
    await run()
    expect(argsOf((await posts())[0])).toEqual({ channel: OPS, title, text })
  })

  it('posts Today\'s cards to the picked channel, approved by the pick, with the link to Today', async () => {
    await pick(OPS)
    const slot = await check({ text: 'found 1 thing; couldn\'t read refunds', failure: 'incomplete' })
    await card(slot.key, 'oversold', 'Trail Shell Jacket is oversold by 2')
    await run()
    const [p] = await posts()
    expect(p).toMatchObject({ state: 'approved', verdict: 'run', origin: 'routine', asked_by: ADMIN })
    expect(argsOf(p)).toEqual({ channel: OPS, title: '1 thing needs the team today', text: '• Negative stock: 2 units short\nNot checked: refunds.' })
    expect(scheduler.scheduled.map(s => s.id)).toEqual([`outbox-send:${p!.id}`])
    const [call] = await send({ ok: true, value: { ref: 'ok', post: { ts: '1.5', bot: false } } })
    expect(JSON.parse((await posts())[0]!.result_json!)).toEqual({ ref: 'ok' })
    expect(call!.args).toEqual({ channelId: OPS, title: '1 thing needs the team today', text: '• Negative stock: 2 units short\nNot checked: refunds.', link: { kind: 'today' } })
    expect((await posts())[0]!.state).toBe('sent')
  })

  it('where Inhouse is on in the channel, its own bot says it, with the same words stored', async () => {
    await pick(OPS)
    const slack = slackStore({ db })
    await slack.save({ on: { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }, channels: [{ id: OPS, name: 'ops-alerts' }], ifRev: 0 }, { actorId: ADMIN, requestId: 'req_on', nowMs: 1 })
    const slot = await check({ text: 'found 1 thing' })
    await card(slot.key, 'oversold', 'Trail Shell Jacket is oversold by 2')
    await run()
    const [call] = await send({ ok: true, value: { ref: 'ok', post: { ts: '1.5', bot: true } } })
    expect(JSON.parse((await posts())[0]!.result_json!)).toEqual({ ref: 'ok', post: { ts: '1.5', bot: true, items: [{ id: `p_oversold_${DAY}`, fix: true }] } })
    expect(call!.args).toMatchObject({ text: '• Negative stock: 2 units short', bot: { text: '1 thing needs the team today\n• Negative stock: 2 units short', blocks: expect.arrayContaining([expect.objectContaining({ accessory: expect.objectContaining({ action_id: 'fix', value: `p_oversold_${DAY}` }) })]) } })
    await db.batch(['slack_channels', 'slack_settings'].map(t => db.prepare(`DELETE FROM ${t}`)))
  })

  it('a failed check, and one with a tool nobody could read, say so', async () => {
    await pick(OPS)
    await check({ failure: 'run_failed', text: "didn't finish" })
    await run()
    expect(argsOf((await posts())[0]).title).toBe("The store wasn't checked today")
    await db.batch([db.prepare('DELETE FROM outbox_actions'), db.prepare('DELETE FROM permission_uses'), db.prepare('DELETE FROM routine_slots')])
    const slot = await check()
    await db.prepare('UPDATE routine_slots SET skipped_tools_json = ? WHERE slot_key = ?').bind(JSON.stringify([{ tool: 'klaviyo', reason: 'paused' }]), slot.key).run()
    await run()
    expect(argsOf((await posts())[0]).text).toContain('Not checked: Klaviyo.')
  })

  it.each([
    ['found nothing', {}, 'Nothing needs the team today.', '1 fix from an earlier day is still open.'],
    ['failed', { failure: 'run_failed', text: "didn't finish" }, "The store wasn't checked today", "The store check didn't finish, so there may be problems it hasn't found.\n1 fix from an earlier day is still open."],
    ['had no store', { failure: 'not_connected' }, "The store wasn't checked today", "Shopify isn't connected, so the store wasn't checked.\n1 fix from an earlier day is still open."],
  ])('an earlier day\'s card with an open fix, on a day the check %s: counted at the end only', async (_, over, title, text) => {
    await pick(OPS)
    await fixFromYesterday('oversold')
    await check(over)
    await run()
    expect(argsOf((await posts())[0])).toEqual({ channel: OPS, title, text })
  })

  it('beside a card found today it isn\'t counted with it, and one today\'s check found again is', async () => {
    await pick(OPS)
    await fixFromYesterday('oversold')
    await fixFromYesterday('late-orders')
    const slot = await check({ text: 'found 1 thing' })
    await card(slot.key, 'oversold', 'Trail Shell Jacket is oversold by 2')
    await run()
    expect(argsOf((await posts())[0])).toEqual({ channel: OPS, title: '1 thing needs the team today', text: '• Negative stock: 2 units short\n1 fix from an earlier day is still open.' })
  })

  it.each([
    ['went out', { ok: true, value: { ref: 'ok' } }, 'sent'],
    ['was refused', { ok: false, error: { code: 'upstream_rejected', message: 'no' }, sent: 'no' }, 'failed'],
    ['is unclear', { ok: false, error: { code: 'upstream_unavailable', message: '?' }, sent: 'unknown' }, 'needs_check'],
  ] as const)('once a day: after a send that %s, neither the task again nor a later check makes another', async (_, answer, state) => {
    await pick(OPS)
    await check()
    await run()
    await run()
    expect(await posts()).toHaveLength(1)
    await send(answer)
    const later = await addSlot({ claimed: ENDED + 10 * MIN, state: 'ended', ended: ENDED + 12 * MIN, text: 'found 1 thing', kind: 'manual' })
    await card(later.key, 'oversold', 'Another product is oversold')
    await run(ENDED + 13 * MIN)
    expect((await posts()).map(p => p.state)).toEqual([state])
    expect(scheduler.scheduled).toEqual([])
  })

  it('posts nothing while off, after its permission ended, or past the morning', async () => {
    await check()
    await pick(null)
    await run()
    await pick(OPS)
    await run(ENDED + 3 * 60 * MIN)
    await db.prepare('UPDATE permission_grants SET revoked_at_ms = 1').run()
    await run()
    expect(await posts()).toEqual([])
    expect((await notifyChannelStore({ db }).list()).channels.find(c => c.channelId === OPS)?.summary).toEqual({ on: false })
  })

  it('its chat id is one nobody can make, and Approvals still reads its cards: approved, waiting and unclear', async () => {
    expect(ChatIdSchema.safeParse(SUMMARY_CHAT).success).toBe(false)
    await pick(OPS)
    await check()
    await run()
    const store = outboxStore({ db })
    const viewer = { memberId: ADMIN, role: 'admin' as const }
    const cards = async () => ActionsListSchema.parse({ items: await store.cards(viewer, await store.list(viewer, {}), NOW) }).items.map(c => [c.state, c.chatId])
    expect(await cards()).toEqual([['approved', null]])
    await send({ ok: false, error: { code: 'upstream_unavailable', message: '?' }, sent: 'unknown' })
    expect(await cards()).toEqual([['needs_check', null]])
    // The permission's one post a day is used, so another waits for an OK.
    await db.prepare('DELETE FROM outbox_actions').run()
    await run()
    expect(await cards()).toEqual([['waiting', null]])
  })

  it('waits while Slack is paused, the hub is down or the brand is paused, with no card, then posts', async () => {
    await pick(OPS)
    await check()
    for (const s of ['paused', 'down'] as const) {
      slack = s
      await run()
      expect(scheduler.scheduled).toEqual([{ id: summaryTaskId(DAY), kind: 'today-summary', dueAtMs: NOW + 10 * MIN }])
    }
    slack = 'active'
    await db.prepare('UPDATE outbox_gate SET paused = 1').run()
    await run()
    expect(scheduler.scheduled).toHaveLength(1)
    expect(await posts()).toEqual([])
    await db.prepare('UPDATE outbox_gate SET paused = 0').run()
    await run(NOW + 10 * MIN)
    expect((await posts()).map(p => p.state)).toEqual(['approved'])
  })

  it('the Admin who picked it left: another Admin is asked in their place', async () => {
    await pick(OPS)
    await check()
    await person(db, ADMIN, 'admin', 'removed')
    await db.prepare("UPDATE members SET status = 'removed' WHERE kind = 'person' AND role = 'admin'").run()
    await person(db, 'm_summary_next', 'admin')
    await run()
    expect((await posts()).map(p => [p.state, p.asked_by])).toEqual([['approved', 'm_summary_next']])
  })

  it('the pick covers the summary alone: a post of the agent\'s to the same channel still asks', async () => {
    await pick(OPS)
    const r = await outbox(db, () => NOW).request(
      { asker: { memberId: ADMIN, role: 'admin' }, origin: 'chat', chatId: 'c_x', jobId: null, nowMs: NOW, invocation: { runId: 'r', turnId: 't', toolUseId: 'tu_summary' } },
      { operation: 'slack.channel.post', args: { channel: OPS, text: 'Hello' } }, { mode: 'tool' })
    expect(r.outcome).toBe('waiting')
  })

  it('the two marks swap channels in one save, each with its own permission, and one going leaves the other\'s', async () => {
    const live = async () => (await db.prepare('SELECT scope_key, routine_id IS NOT NULL AS summary FROM permission_grants WHERE revoked_at_ms IS NULL ORDER BY summary').all<{ scope_key: string; summary: number }>()).results.map(g => [g.scope_key, g.summary])
    await pick(OPS, { alerts: OTHER })
    expect(await live()).toEqual([[`channelId=${OTHER}`, 0], [`channelId=${OPS}`, 1]])
    const swapped = await pick(OTHER, { alerts: OPS })
    expect(swapped.channels.map(c => [c.channelId, c.alerts, c.summary?.on])).toEqual([[OPS, true, undefined], [OTHER, false, true]])
    expect(await live()).toEqual([[`channelId=${OPS}`, 0], [`channelId=${OTHER}`, 1]])
    await pick(OPS, { alerts: OPS })
    await pick(OPS)
    expect(await live()).toEqual([[`channelId=${OPS}`, 1]])
  })
})
