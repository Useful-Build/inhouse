// "Fix this" in the morning summary, from the press to the first turn, over the real Today store, D1 and the hub's bot. Ways
// it can fail:
//  1. a second press, or a second person, starts the same fix twice;
//  2. it runs before its thread is known as one others read, so it could use what is its starter's own;
//  3. a task started in the app, with what it has read, moves to a channel;
//  4. a line that isn't on Today any more starts something;
//  5. someone who isn't linked, a guest, or another workspace starts one;
//  6. Slack is down for a moment, and the fix is claimed but never starts;
//  7. it's claimed but its thread isn't up yet: a click in the app then runs it as its starter's own, or a crash loses it;
//  8. by the time it can start it's over, its presser may not ask any more, or its channel isn't Inhouse's to write in;
//  9. a button is for another problem than its line, or the summary says less with its buttons than without;
//  10. what stops the problem already went out, and the fix started here isn't told, so it offers the stop again.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KIND_KEYS } from '../../shared/contract/today-kinds.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { fixText } from '../prompt/fix.ts'
import { intlZone } from '../routines/slots.ts'
import { account, ceiling, person } from '../permissions/test-support.ts'
import { itemId } from '../today/ids.ts'
import { brandZone } from '../today/result.ts'
import { problemLine } from '../today/summary.ts'
import { addSlot } from '../today/test-kit.ts'
import { takeFixPress } from './fix.ts'
import { inboxDeps } from './inbox.ts'
import { sweepInbox } from './inbox-task.ts'
import { inSlack, othersRead } from './shared.ts'
import { summaryAsBot } from './summary.ts'
import { resetSlack, slackWorld, stores } from './test-support.ts'

const db = env.DB
const CH = 'C0TEST0001', SUMMARY_TS = '1763900000.000100'
const ADA = 'm_slackfix_ada', BEN = 'm_slackfix_ben'
const ON = { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }
let w: ReturnType<typeof slackWorld>
let date: string
let slot: string
const at = (actorId: string) => ({ actorId, requestId: crypto.randomUUID(), nowMs: Date.now() })
const link = (userId: string, memberId: string) => stores.slack.link({ teamId: 'T0TEST0001', userId, name: 'x' }, at(memberId))

/** The clock from here on, this much ahead. */
const later = (ms: number) => { const real = Date.now; vi.spyOn(Date, 'now').mockImplementation(() => real() + ms) }
afterEach(() => { vi.restoreAllMocks() })

beforeEach(async () => {
  await resetSlack()
  await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'connector_accounts', 'permission_ceiling'].map(t => db.prepare(`DELETE FROM ${t}`)))
  w = slackWorld()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await person(db, ADA, 'member')
  await person(db, BEN, 'member')
  await db.prepare("UPDATE members SET name = CASE id WHEN ? THEN 'Ada' ELSE 'Ben' END WHERE id IN (?, ?)").bind(ADA, ADA, BEN).run()
  await account(db, 'shopify:store', 1)
  await ceiling(db, 'shopify.product.stop_overselling', { enabled: true, perDayMax: 50, loweredRev: 1 })
  await stores.slack.save({ on: ON, channels: [{ id: CH, name: 'ops-alerts' }], ifRev: 0 }, at(ADA))
  await link('U0TESTADA1', ADA)
  const now = Date.now()
  date = intlZone(await brandZone(db))(now).date
  slot = (await addSlot({ claimed: now - 60_000, state: 'ended', ended: now - 30_000, text: 'found 2 things', localDate: date })).key
})

/** The day's check found this. */
async function found(key: (typeof KIND_KEYS)[number], localDate = date): Promise<string> {
  const id = await itemId(key, localDate)
  const of = localDate === date ? slot : (await addSlot({ claimed: 1, state: 'ended', ended: 2, text: 'found 1 thing', localDate })).key
  const item = {
    key, sev: '#b23c22', area: 'Stock', title: 'Jane Doe’s jacket', sub: 's', cost: null, costNote: '', next: 'n', number: 2, found: [], sources: [{ n: 'SKU', text: 't' }],
    id, since: null, foundAt: { iso: new Date(1).toISOString(), ms: 1 }, routineRun: 'r_x',
  }
  await db.prepare('INSERT INTO today_items (id, key, slot_key, run_id, local_date, item_json, claimed_at_ms, created_at_ms, first_slot_key) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)')
    .bind(id, key, of, 'r_x', localDate, JSON.stringify(item), of).run()
  return id
}
const press = (value: string, user = 'U0TESTADA1', team = 'T0TEST0001', channel = CH) => w.deliver('actions', `payload=${encodeURIComponent(JSON.stringify({
  type: 'block_actions', team: { id: team }, user: { id: user }, channel: { id: channel }, container: { type: 'message', message_ts: SUMMARY_TS }, trigger_id: '1.2.a', actions: [{ action_id: 'fix', value }],
}))}`)
const whispered = () => w.slack.whispers.map(x => [x.user, x.text])
const said = () => w.slack.messages.map(m => m.text)
const fixes = async () => (await db.prepare('SELECT chat_id, started_by FROM today_fixes WHERE closed_at_ms IS NULL').all<{ chat_id: string; started_by: string }>()).results

describe('the button', () => {
  it('starts the fix in a thread of its own, as its presser, where nothing of theirs alone may be used', async () => {
    const id = await found('oversold')
    expect((await press(id)).status).toBe(200)
    expect(said()).toEqual(['Ada started this fix: Negative stock', 'Working on it.'])
    const [opener, working] = w.slack.messages
    expect(opener!.thread_ts).toBeUndefined()
    expect(working!.thread_ts).toBe(opener!.ts)
    const [fix] = await fixes()
    expect(fix!.started_by).toBe(ADA)
    expect(w.agent.fixes).toMatchObject([{ chatId: fix!.chat_id, by: { kind: 'person', memberId: ADA } }])
    expect(w.agent.sharedAtSubmit).toEqual([true])
    expect(await othersRead(db, fix!.chat_id)).toBe(true)
  })

  it("tells the fix when what stops the problem already went out, as the app's button does (failure 10)", async () => {
    const id = await found('oversold')
    const args = JSON.stringify({ variantId: 'gid://shopify/ProductVariant/7' }), now = Date.now()
    await db.prepare(
      `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
         args_json, payload_hash, records, units, card_json, detail_json, result_json, report, final_at_ms, expires_at_ms, kind, items_n, created_at_ms, updated_at_ms)
       VALUES ('ac_slackfix_stop', 1, 'sent', 'exact', 'chat', 'tool', ?1, ?1, 'c_other', 'shopify:store', 1, 'shopify.product.stop_overselling', 1, ?2, 'k', ?3, 'h', 1, 1, '{}', ?4, '{"ref":"x"}', 'tool', ?5, 9e15, 'single', 0, ?5, ?5)`,
    ).bind(ADA, JSON.stringify({ shop: 'store-a' }), args, JSON.stringify({ rows: [{ ref: 'Variant 7', product: 'Jacket, M', sku: 'SKU' }] }), now).run()
    await press(id)
    expect(w.agent.fixes[0]!.input.text).toBe(fixText('oversold', { stopped: true, rules: [] }))
    await db.prepare("DELETE FROM outbox_actions WHERE id = 'ac_slackfix_stop'").run()
  })

  it("tells the fix what the team's rules leave out of its kind, as the app's button does", async () => {
    const id = await found('oversold')
    await db.prepare("INSERT INTO check_rules (id, kind, words, skus_json, made_by, made_at_ms) VALUES ('cr_slackfix', 'oversold', 'preorder products', '[\"LIN-NAT-L\"]', ?, 1)").bind(ADA).run()
    try {
      await press(id)
      expect(w.agent.fixes[0]!.input.text).toBe(fixText('oversold', { stopped: false, rules: [{ id: 'cr_slackfix', kind: 'oversold', words: 'preorder products', skus: ['LIN-NAT-L'] }] }))
      expect(w.agent.fixes[0]!.input.text).toContain('"LIN-NAT-L"')
    } finally {
      await db.prepare("DELETE FROM check_rules WHERE id = 'cr_slackfix'").run()
    }
  })

  it('pressed twice, at once and later, starts one fix', async () => {
    const id = await found('oversold')
    await Promise.all([press(id), press(id)])
    await press(id)
    expect(w.agent.fixes).toHaveLength(1)
    expect(said().filter(t => t!.includes('started this fix'))).toHaveLength(1)
  })

  it('one someone else has says who has it', async () => {
    const id = await found('oversold')
    await link('U0TESTBEN1', BEN)
    await press(id)
    await press(id, 'U0TESTBEN1')
    expect(whispered()).toEqual([['U0TESTBEN1', 'Ada is on this one already.']])
    expect(w.agent.fixes).toHaveLength(1)
  })

  it('one they started in the app stays in the app', async () => {
    const id = await found('oversold')
    const started = await stores.today.startFix(id, at(ADA))
    if (!('fix' in started)) throw new Error('not started')
    await press(id)
    expect(whispered()).toEqual([['U0TESTADA1', 'You’ve started this one already.']])
    expect(await stores.slack.threadOf(started.fix.chatId)).toBeNull()
    expect([said(), w.agent.fixes]).toEqual([[], []])
  })

  it('a line that isn’t on Today any more says so', async () => {
    const old = await found('oversold', '2020-01-01')
    const aside = await found('out-of-stock')
    await stores.today.setAside({ id: aside, reason: 'done', ifRev: 0 }, at(ADA))
    for (const id of [old, aside]) await press(id)
    expect(whispered()).toEqual(Array(2).fill(['U0TESTADA1', 'This one isn’t on Today any more.']))
    expect([await fixes(), w.agent.fixes]).toEqual([[], []])
  })

  it('does nothing for someone not linked, a guest or another workspace', async () => {
    const id = await found('oversold')
    await stores.slack.unlink(at(ADA))
    await press(id)
    await press(id, 'U0TESTGST1')
    await press(id, 'U0TESTADA1', 'T0ELSEWHERE')
    expect(whispered()).toEqual([['U0TESTADA1', expect.stringContaining('Link your Slack account')], ['U0TESTGST1', expect.stringContaining('only answers full members')]])
    expect([said(), await fixes(), w.agent.fixes]).toEqual([[], [], []])
  })

  it('Slack down for a moment only holds it up', async () => {
    const id = await found('oversold')
    w.slack.failNext.set('chat.postMessage', 'internal_error')
    await press(id)
    expect(w.agent.fixes).toEqual([])
    await db.prepare('UPDATE slack_inbox SET claimed_at_ms = 1').run()
    await sweepInbox(inboxDeps(w.env, 'req-sweep'))
    expect(w.agent.fixes).toHaveLength(1)
    expect(said()).toEqual(['Ada started this fix: Negative stock', 'Working on it.'])
  })

  /** Claimed, with Slack down for the first message. */
  async function claimed(key: 'oversold' | 'out-of-stock' = 'oversold') {
    const id = await found(key)
    w.slack.failNext.set('chat.postMessage', 'internal_error')
    await press(id)
    const [fix] = await fixes()
    expect([fix!.started_by, said(), w.agent.fixes]).toEqual([ADA, [], []])
    return { id, chatId: fix!.chat_id }
  }
  const sweep = async () => {
    await db.prepare('UPDATE slack_inbox SET claimed_at_ms = 1 WHERE done_at_ms IS NULL').run()
    await sweepInbox(inboxDeps(w.env, `req-${crypto.randomUUID()}`))
  }
  const waiting = async () => (await db.prepare('SELECT COUNT(*) AS n FROM slack_inbox WHERE done_at_ms IS NULL').first<{ n: number }>())!.n

  it('is one others read from the claim on, so a click in the app before its thread is up runs it as that', async () => {
    const { id, chatId } = await claimed()
    const click = await stores.today.startFix(id, at(ADA))
    if (!('fix' in click)) throw new Error('not theirs')
    expect(click.fix).toMatchObject({ chatId, send: true })
    expect(await othersRead(db, chatId)).toBe(true)
    expect((await stores.slack.threadOf(chatId))!.opening).toBe(true)
    await sweep()
    const [opener] = w.slack.messages
    expect(await stores.slack.threadOf(chatId)).toMatchObject({ opening: false, threadTs: opener!.ts, askedTs: opener!.ts, seenTs: opener!.ts, shared: true })
    // One start wherever it's sent from: the agent takes the same key once.
    expect(w.agent.fixes.map(f => f.input.clientTurnKey)).toEqual([click.fix.turnKey])
  })

  it('cut off right after the claim, the next sweep starts it', async () => {
    const itemId = await found('oversold')
    expect(await takeFixPress({ env: w.env, requestId: 'req-cut', nowMs: Date.now() }, { teamId: 'T0TEST0001', itemId, at: { channelId: CH, userId: 'U0TESTADA1', ts: SUMMARY_TS } })).toMatch(/^fix:/)
    expect(w.agent.fixes).toEqual([])
    await Promise.all([sweep(), sweep()])
    expect(w.agent.fixes).toHaveLength(1)
    expect([w.agent.sharedAtSubmit, said()]).toEqual([[true], ['Ada started this fix: Negative stock', 'Working on it.']])
  })

  it('a first message whose answer was lost is said again, and that one’s thread is the task’s', async () => {
    const id = await found('oversold')
    w.slack.loseAnswer.add('chat.postMessage')
    await press(id)
    await sweep()
    const [fix] = await fixes()
    const openers = w.slack.messages.filter(m => m.text!.includes('started this fix'))
    expect((await stores.slack.threadOf(fix!.chat_id))!.threadTs).toBe(openers.at(-1)!.ts)
    expect(w.agent.fixes).toHaveLength(1)
  })

  it('set aside, taken over or started again before it could start, the old start does nothing', async () => {
    await link('U0TESTBEN1', BEN)
    const aside = await claimed('out-of-stock')
    await stores.today.setAside({ id: aside.id, reason: 'done', ifRev: 0 }, at(ADA))
    await sweep()
    expect([said(), whispered(), w.agent.fixes, await waiting()]).toEqual([[], [], [], 0])

    const { id } = await claimed()
    later(20_000)
    await press(id, 'U0TESTBEN1')
    const [bens] = await fixes()
    expect(bens!.started_by).toBe(BEN)
    await sweep()
    expect(w.agent.fixes.map(f => f.chatId)).toEqual([bens!.chat_id])
    expect(said()).toEqual(['Ben started this fix: Negative stock', 'Working on it.'])
  })

  it('started again in the app before its thread was up, it’s the app’s start, and still the channel’s task', async () => {
    const { id, chatId } = await claimed()
    later(20_000)
    const again = await stores.today.startFix(id, at(ADA))
    if (!('fix' in again)) throw new Error('not theirs')
    expect([again.fix.chatId, again.fix.send, await othersRead(db, chatId)]).toEqual([chatId, true, true])
    await sweep()
    expect([said(), w.agent.fixes, await waiting()]).toEqual([[], [], 0])
    // Its answer opens the thread (conversation.test.ts).
    expect((await stores.slack.threadOf(chatId))!.opening).toBe(true)
  })

  it('set aside after "Working on it" went up, that goes', async () => {
    const id = await found('oversold')
    w.agent.refuseNext = 'draining'
    await press(id)
    expect(said()).toHaveLength(2)
    await stores.today.setAside({ id, reason: 'done', ifRev: 0 }, at(ADA))
    await sweep()
    expect([said(), w.agent.fixes, await waiting()]).toEqual([['Ada started this fix: Negative stock'], [], 0])
  })

  it('its presser’s second try, once it stopped, is one start', async () => {
    const { id, chatId } = await claimed()
    later(20_000)
    await press(id)
    await sweep()
    expect(w.agent.fixes.map(f => f.chatId)).toEqual([chatId])
    expect([said(), await waiting()]).toEqual([['Ada started this fix: Negative stock', 'Working on it.'], 0])
  })

  it.each([
    ['its presser unlinked', () => stores.slack.unlink(at(ADA)), 'Link your Slack account'],
    ['the channel was taken off', async () => stores.slack.save({ on: ON, channels: [], ifRev: (await stores.slack.setup()).rev }, at(ADA)), 'isn’t on in this channel'],
    ['the channel was shared with another company', async () => { w.slack.channels.get(CH)!.is_ext_shared = true }, 'another company'],
  ])('nothing starts when %s first', async (_, change, told) => {
    await claimed()
    await change()
    await sweep()
    expect([said(), w.agent.fixes, await waiting()]).toEqual([[], [], 0])
    expect(whispered()).toEqual([['U0TESTADA1', expect.stringContaining(told)]])
  })

  it('one whose thread is in a channel Inhouse has left isn’t started again there', async () => {
    const id = await found('oversold')
    await press(id)
    w.agent.fixes = []
    later(20_000)
    await stores.slack.save({ on: ON, channels: [{ id: 'C0TEST0002', name: 'general' }], ifRev: (await stores.slack.setup()).rev }, at(ADA))
    const before = said()
    await press(id, 'U0TESTADA1', 'T0TEST0001', 'C0TEST0002')
    expect([said(), w.agent.fixes]).toEqual([before, []])
    expect(whispered()).toEqual([['U0TESTADA1', 'Inhouse couldn’t start this fix here. Today says where it is.']])
  })

  it('the first message isn’t put in a channel Inhouse has left either', async () => {
    const { id } = await claimed()
    later(20_000)
    w.slack.channels.get(CH)!.is_ext_shared = true
    await stores.slack.save({ on: ON, channels: [{ id: CH, name: 'ops-alerts' }, { id: 'C0TEST0002', name: 'general' }], ifRev: (await stores.slack.setup()).rev }, at(ADA))
    await press(id, 'U0TESTADA1', 'T0TEST0001', 'C0TEST0002')
    expect([said(), w.agent.fixes]).toEqual([[], []])
    expect(whispered()).toEqual([['U0TESTADA1', 'Inhouse couldn’t start this fix here. Today says where it is.']])
  })

  it('Slack refusing the first message is said, and it can be started again', async () => {
    const id = await found('oversold')
    w.slack.failNext.set('chat.postMessage', 'msg_too_long')
    await press(id)
    expect(whispered()).toEqual([['U0TESTADA1', 'Inhouse couldn’t start this fix here. Today says where it is.']])
    expect([w.agent.fixes, await waiting()]).toEqual([[], 0])
    later(20_000)
    await press(id)
    expect(w.agent.fixes).toHaveLength(1)
    expect(said()).toEqual(['Ada started this fix: Negative stock', 'Working on it.'])
  })

  it('an answer someone else has isn’t replaced, and one’s own stopped task from the app isn’t moved', async () => {
    const [answered, stopped] = [await found('oversold'), await found('out-of-stock')]
    await stores.today.startFix(answered, at(BEN))
    await db.prepare('UPDATE today_fixes SET answered_at_ms = started_at_ms + 1').run()
    await stores.today.startFix(stopped, at(ADA))
    later(20_000)
    for (const id of [answered, stopped]) await press(id)
    expect(whispered().map(x => x[1])).toEqual(['Ben had this one looked into already. Today says what came of it.', 'You’ve started this one already.'])
    expect([said(), w.agent.fixes, (await fixes()).length]).toEqual([[], [], 2])
  })

  it('one that can’t start takes back "Working on it" and says why', async () => {
    const id = await found('oversold')
    w.agent.refuseNext = 'queue_full'
    await press(id)
    expect(said()).toEqual(['Ada started this fix: Negative stock'])
    expect(whispered()).toEqual([['U0TESTADA1', 'Too much is waiting right now. Ask again in a few minutes.']])
  })
})

it('a fix’s end is looked at for a thread, wherever it was started', async () => {
  await runInDurableObject(brandAgent(env), async (_i, s) => {
    const { sql } = s.storage
    for (const source of ['fix', 'person']) {
      sql.exec(`INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, state, priority, text, attachments_json, model, picker_id, side_model, effort, max_turns, answer_position, source, created_at_ms)
        VALUES (?, 'r', ?, 'm', 1, 'fx_1.1', 'h', 'ended', 'next', 't', '[]', 'm', 'p', 's', 'low', 1, 'x', ?, 1)`, `t_${source}`, `c_${source}`, source)
    }
    expect([inSlack(sql, 'c_fix'), inSlack(sql, 'c_person')]).toEqual([true, false])
  })
})

describe('the summary as Inhouse says it', () => {
  const row = (text: string, channelId = CH) => ({ scope_json: JSON.stringify({ channelId }), args_json: JSON.stringify({ channel: channelId, title: '2 things need the team today', text }), tool_use_id: date })

  it('has every line of the post, with each problem’s own button', async () => {
    const [short, out] = [await found('oversold'), await found('out-of-stock')]
    const m = (await summaryAsBot(db, row(`• ${problemLine({ key: 'out-of-stock', number: 2 })}\n• Negative stock: 2 units short\n• Another problem on Today\nNot checked: refunds.`)))!.message
    const lines = (m.blocks as { type: string; text?: { text: string }; accessory?: { value: string; text: { text: string } } }[]).filter(b => b.type === 'section')
    expect(lines.map(b => [b.text!.text, b.accessory?.value])).toEqual([
      [problemLine({ key: 'out-of-stock', number: 2 }), out], ['Negative stock: 2 units short', short], ['Another problem on Today', undefined], ['Not checked: refunds.', undefined],
    ])
    expect(m.blocks[0]).toMatchObject({ type: 'header', text: { text: '2 things need the team today' } })
    expect(m.text).toContain('2 things need the team today\n• ')
    expect(m.text).toContain('Not checked: refunds.')
    expect(JSON.stringify(m)).not.toContain('Jane')
  })

  it('is the connection’s to post in a channel Inhouse isn’t on in, and while it’s off', async () => {
    expect(await summaryAsBot(db, row('• x', 'C0OTHER001'))).toBeNull()
    await stores.slack.save({ on: null, channels: [{ id: CH, name: 'ops-alerts' }], ifRev: (await stores.slack.setup()).rev }, at(ADA))
    expect(await summaryAsBot(db, row('• x'))).toBeNull()
  })
})
