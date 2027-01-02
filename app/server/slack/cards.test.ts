// A waiting change as a card in Slack, from the outbox to the thread and back, over the real outbox, D1 and the hub's bot.
// Ways it can fail:
//  1. the card says less than the app's, or something a channel shouldn't read;
//  2. a yes counts for a card that isn't the one shown, or twice;
//  3. someone who may not answer it does: no link, a guest, another member, a Member on an Admin's card;
//  4. a refund, spending, a message to a customer or a connected tool's call is approved in Slack, by a made-up press too;
//  5. No or a change doesn't reach the outbox, or sends something;
//  6. the card doesn't end with who answered and what was done, or an older state lands over a newer one;
//  7. a card past a limit still offers Approve, or doesn't say why it can't be approved, or never offers it again.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lastLineId } from '../db/test-support.ts'
import { Asks, deliverTaskId } from '../do/brand-agent/asks.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { TaskContext } from '../do/brand-agent/scheduler.ts'
import { createDueTasksTable } from '../do/brand-agent/scheduler.ts'
import { ADMIN, ASKER, OTHER, outbox, requestCtx, rowOf, sendNow, tagArgs, world } from '../outbox/test-support.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { d1Chat, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import { cardsOf } from '../outbox/card.ts'
import { cardRow } from '../outbox/group/read.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { cardWith, drain, FIX, fixWorld, stepHub, tag } from '../outbox/group/test-support.ts'
import { LAPSE_TEXT, LIMIT_RAISED_TEXT } from '../outbox/words.ts'
import { inboxDeps } from './inbox.ts'
import { cardMessage, outcomeText, showCard, slackCard, slackCardTask, SLACK_CARD_KIND } from './cards.ts'
import { resetSlack, slackWorld, stores } from './test-support.ts'

const db = env.DB
const CH = 'C0TEST0001', TS = '1763900000.000100', CHAT = 'c_ob_chat'
let w: ReturnType<typeof slackWorld>
beforeEach(async () => {
  await resetSlack()
  await world(db)
  w = slackWorld()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const at = (actorId: string) => ({ actorId, requestId: crypto.randomUUID(), nowMs: Date.now() })
  await stores.slack.save({ on: { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }, channels: [{ id: CH, name: 'ops-alerts' }], ifRev: (await stores.slack.setup()).rev }, at(ADMIN))
  await stores.slack.link({ teamId: 'T0TEST0001', userId: 'U0TESTADA1', name: 'Ada' }, at(ASKER))
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 1)').bind(CHAT, ASKER, 'x'),
    db.prepare('UPDATE chats SET deleted_at_ms = NULL, owner_id = ? WHERE id = ?').bind(ASKER, CHAT),
    db.prepare("UPDATE members SET name = CASE id WHEN ? THEN 'Ada' ELSE 'Ben' END WHERE id IN (?, ?, ?)").bind(ASKER, ASKER, ADMIN, OTHER),
  ])
  await stores.slack.track({ chatId: CHAT, ownerId: ASKER, channelId: CH, threadTs: TS, askedTs: TS, shared: true }, 't', 1)
})
const link = (userId: string, memberId: string) => stores.slack.link({ teamId: 'T0TEST0001', userId, name: 'x' }, { actorId: memberId, requestId: crypto.randomUUID(), nowMs: Date.now() })

/** A tag call that waits for its answer, shown in the thread. */
async function waits(order = 9001): Promise<OutboxActionRow> {
  const r = await outbox(db, Date.now).request(requestCtx({ nowMs: Date.now() }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  if (r.outcome !== 'waiting' && r.outcome !== 'collected') throw new Error(r.outcome)
  await show(r.action.id)
  return (await rowOf(db, r.action.id))!
}
const show = (id: string) => showCard({ ...inboxDeps(w.env, 'req-card'), db }, id)
type Button = { type: string; text: { text: string }; action_id: string; value?: string; url?: string }
const cardsIn = () => w.slack.messages.filter(m => m.user === 'U0TESTBOT1')
const buttons = (m = cardsIn().at(-1)!) => (m.blocks as { type: string; elements?: Button[] }[]).filter(b => b.type === 'actions').flatMap(b => b.elements!)
const press = (b: Pick<Button, 'action_id' | 'value'>, user = 'U0TESTADA1', o: { channel?: string; team?: string; thread?: string } = {}) => w.deliver('actions', `payload=${encodeURIComponent(JSON.stringify({
  type: 'block_actions', team: { id: o.team ?? 'T0TEST0001' }, user: { id: user }, channel: { id: o.channel ?? CH }, trigger_id: '1.2.abc', container: { type: 'message', message_ts: cardsIn().at(-1)?.ts ?? '1.1', thread_ts: o.thread ?? TS }, actions: [b],
}))}`)
const send = (view: object, note: string | null, user = 'U0TESTADA1') => w.deliver('actions', `payload=${encodeURIComponent(JSON.stringify({
  type: 'view_submission', team: { id: 'T0TEST0001' }, user: { id: user }, view: { ...view, state: { values: { note: { note: { type: 'plain_text_input', value: note } } } } },
}))}`)
const button = (label: string) => buttons().find(b => b.text.text === label)!
const whispered = () => w.slack.whispers.map(x => [x.user, x.text])

describe('a card whose send’s answer was lost', () => {
  it('is found when the send is tried again, so no second card keeps live buttons', async () => {
    const r = await outbox(db, Date.now).request(requestCtx({ nowMs: Date.now() }), { operation: 'shopify.order.tag_add', args: tagArgs(9001) }, { mode: 'tool' })
    if (r.outcome !== 'waiting') throw new Error(r.outcome)
    w.slack.loseAnswer.add('chat.postMessage')
    await expect(show(r.action.id)).rejects.toThrow()
    await show(r.action.id)
    expect(cardsIn()).toHaveLength(1)
    await db.prepare("UPDATE outbox_actions SET state = 'denied', rev = rev + 1 WHERE id = ?").bind(r.action.id).run()
    await show(r.action.id)
    expect(cardsIn().map(m => buttons(m))).toEqual([[]])
  })

  it('is found by its buttons and ended when it is answered in Inhouse, with no second card', async () => {
    const a = await waits()
    await db.prepare("DELETE FROM slack_posts WHERE key = ?").bind(`action:${a.id}`).run()
    await db.prepare("UPDATE outbox_actions SET state = 'denied', approved_by = NULL, rev = rev + 1 WHERE id = ?").bind(a.id).run()
    await show(a.id)
    expect(cardsIn()).toHaveLength(1)
    expect(buttons(cardsIn()[0])).toEqual([])
  })
})

describe('the card (failure 1)', () => {
  it('says what it will do, where and to what, with its three answers', async () => {
    await waits()
    const m = cardsIn()[0]!
    expect(m).toMatchObject({ channel: CH, thread_ts: TS, text: 'Add a tag to order 9001?' })
    expect(JSON.stringify(m.blocks)).toContain('Tag: vip')
    expect(JSON.stringify(m.blocks)).toContain('Shopify (Store A)')
    expect(buttons().map(b => b.text.text)).toEqual(['Approve', 'No', 'Change something'])
  })

  it('names the order, never its customer', async () => {
    const a = await waits()
    await db.prepare('UPDATE outbox_actions SET detail_json = ? WHERE id = ?').bind(JSON.stringify({ rows: [{ ref: 'Order 9001', order: '#1042', customer: 'Alex Moore' }] }), a.id).run()
    await show(a.id)
    expect(cardsIn()[0]!.text).toBe('Add a tag to order #1042?')
    expect(JSON.stringify(cardsIn()[0]!.blocks)).not.toContain('9001')
    expect(JSON.stringify(cardsIn()[0])).not.toContain('Alex')
    await db.prepare('UPDATE outbox_actions SET detail_json = ? WHERE id = ?').bind(JSON.stringify({ rows: [{ ref: 'Order 9001', notFound: true }] }), a.id).run()
    await show(a.id)
    expect(JSON.stringify(cardsIn()[0]!.blocks)).toContain('Order 9001: not found in the store')
  })

  it('names several orders on their one line, and leaves the same digits in a tag alone', async () => {
    const a = await waits()
    const card = { ...JSON.parse(a.card_json) as object, title: 'Add a tag to 2 orders', lines: ['Tag: order 9001', 'Orders: 9001, 9002'] }
    await db.prepare('UPDATE outbox_actions SET card_json = ?, detail_json = ? WHERE id = ?').bind(JSON.stringify(card), JSON.stringify({ rows: [{ ref: 'Order 9001', order: '#1042' }, { ref: 'Order 9002', order: '#1043' }] }), a.id).run()
    await show(a.id)
    const said = JSON.stringify(cardsIn()[0]!.blocks)
    expect(said).toContain('Tag: order 9001\\nOrders: #1042, #1043')
    expect(said).not.toContain('Order 9001:')
  })

  it('names a card with no order line by the store names alone, never the internal ids', async () => {
    const a = await waits()
    const card = { ...JSON.parse(a.card_json) as object, title: 'Tag 2 orders as “vip”', lines: [] }
    await db.prepare('UPDATE outbox_actions SET card_json = ?, detail_json = ? WHERE id = ?').bind(JSON.stringify(card), JSON.stringify({ rows: [{ ref: 'Order 9001', order: '#1042' }, { ref: 'Order 9002', order: '#1043' }] }), a.id).run()
    await show(a.id)
    const said = JSON.stringify(cardsIn()[0]!.blocks)
    expect(said).toContain('#1042\\n#1043')
    expect(said).not.toContain('9001')
    expect(said).not.toContain('9002')
  })

  it('says a draft order’s products by name, with their quantities, instead of the variant ids', async () => {
    const a = await waits()
    const card = { ...JSON.parse(a.card_json) as object, title: 'Create a draft order of 3 items', lines: ['2 × variant 7001', '1 × variant 7009'] }
    await db.prepare('UPDATE outbox_actions SET card_json = ?, detail_json = ? WHERE id = ?').bind(JSON.stringify(card), JSON.stringify({ rows: [{ ref: 'Variant 7001', product: 'Linen shirt, M', quantity: 2 }, { ref: 'Variant 7009', quantity: 1, notFound: true }] }), a.id).run()
    await show(a.id)
    const said = JSON.stringify(cardsIn()[0]!.blocks)
    expect(said).toContain('2 × Linen shirt, M\\n1 × Variant 7009 (not found in the store)')
    expect(said).not.toContain('variant 7001')
    expect(said).not.toContain('Variant 7001:')
  })

  it('names the orders of a list and of a fix’s steps too, each by its own row', async () => {
    const card = (await cardsOf(db, [await waits()], { memberId: ASKER, role: 'admin' }, Date.now()))[0]!
    const said = (o: Partial<typeof card>) => JSON.stringify(cardMessage({ card: { ...card, ...o }, came: null, appOnly: null, who: 'Ada', origin: 'https://inhouse.example.com', chatId: CHAT, answerable: true }).blocks)
    const named = (id: number, order: string) => ({ rows: [{ ref: `Order ${id}`, order }] })
    const list = said({ batch: { itemCount: 2, firstLines: ['Order 9001: add “vip”', 'Order 9002: add “vip”'], firstRows: [], totals: { records: 2, units: 0, unitsLabel: 'units' }, firstDetails: [named(9001, '#1042'), null] } })
    expect(list).toContain('Order #1042: add “vip”\\nOrder 9002: add “vip”')
    const step = (n: number, id: number, order: string) => ({ ...card, n, title: `Hold order ${id}`, lines: ['Reason: address'], detail: named(id, order) })
    const fix = said({ steps: { items: [step(1, 9001, '#1042'), step(2, 9002, '#1043')] } } as unknown as Partial<typeof card>)
    expect(fix).toContain('1. Hold order #1042\\n    Reason: address\\n2. Hold order #1043\\n    Reason: address')
  })

  it('says where a split refund goes, with each amount, and what someone has to pay by hand', async () => {
    const card = (await cardsOf(db, [await waits()], { memberId: ASKER, role: 'admin' }, Date.now()))[0]!
    const note = 'Shopify only records $14.90 of this refund. Someone has to pay the customer that part by hand.'
    const detail = { rows: [{ ref: 'Payment 1', product: 'Gift card', amount: '$10.00' }, { ref: 'Payment 2', product: 'Bank Deposit', amount: '$14.90' }], note }
    const said = JSON.stringify(cardMessage({ card: { ...card, detail }, came: null, appOnly: null, who: 'Ada', origin: 'https://inhouse.example.com', chatId: CHAT, answerable: true }).blocks)
    expect(said).toContain(`Payment 1: Gift card, $10.00\\nPayment 2: Bank Deposit, $14.90\\n${note}`)
  })

  it('a list too long for a card says how many more there are, with a way to them', async () => {
    for (let k = 1; k <= 5; k++) await waits(k)
    for (let k = 100; k < 112; k++) await waits(k)
    const m = cardsIn().at(-1)!
    expect(JSON.stringify(m.blocks)).toContain('And 2 more.')
    expect(buttons(m).at(-1)).toMatchObject({ text: { text: 'See them all in Inhouse' }, url: `https://inhouse.example.com/#/chats/${CHAT}` })
  })

  it('writes nothing in a channel that was taken off, or that another company reads since', async () => {
    const a = await waits()
    const before = JSON.stringify(cardsIn())
    await db.prepare("UPDATE outbox_actions SET state = 'denied', rev = rev + 1 WHERE id = ?").bind(a.id).run()
    const ch = w.slack.channels.get(CH)!
    ch.is_ext_shared = true
    await show(a.id)
    ch.is_ext_shared = false
    await db.prepare('DELETE FROM slack_channels').run()
    await show(a.id)
    expect(JSON.stringify(cardsIn())).toBe(before)
  })

  it('in the app, a waiting card says its task is in a channel, and one of a direct message doesn’t', async () => {
    const a = await waits()
    const inApp = async () => (await cardsOf(db, [(await rowOf(db, a.id))!], { memberId: ASKER, role: 'member' }, Date.now()))[0]!.inChannel
    expect(await inApp()).toBe(true)
    await db.prepare('UPDATE slack_threads SET shared = 0').run()
    expect(await inApp()).toBeUndefined()
  })

  it('a change nobody was asked about has no card', async () => {
    const a = await waits()
    await resetSlack()
    await stores.slack.save({ on: { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }, channels: [], ifRev: 0 }, { actorId: ADMIN, requestId: 'r', nowMs: 1 })
    await stores.slack.track({ chatId: CHAT, ownerId: ASKER, channelId: CH, threadTs: TS, askedTs: TS, shared: true }, 't', 1)
    await db.prepare("UPDATE outbox_actions SET state = 'approved' WHERE id = ?").bind(a.id).run()
    w.slack.messages.length = 0
    await show(a.id)
    expect(cardsIn()).toEqual([])
  })
})

describe('a yes (failures 2 and 6)', () => {
  it('approves it as the app would, and the card ends with who and what was done', async () => {
    const a = await waits()
    const mark = await lastLineId(db)
    expect((await press(button('Approve'))).status).toBe(200)
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'approved', approved_by: ASKER, approved_rev: a.rev + 1 })
    expect(w.agent.poked).toEqual([{ kind: 'outbox-send', id: `outbox-send:${a.id}`, dueAtMs: expect.any(Number) }])
    expect(w.agent.changed).toEqual([a.id])
    expect(await db.prepare("SELECT actor_id FROM audit_log WHERE id > ? AND action = 'action.answered'").bind(mark).first('actor_id')).toBe(ASKER)
    await show(a.id)
    expect(cardsIn()).toHaveLength(1)
    expect(cardsIn()[0]!.text).toBe('Add a tag to order 9001. Approved by Ada. It’s going out now.')
    expect(buttons()).toEqual([])
    await sendNow(db, a.id, Date.now())
    await show(a.id)
    expect(cardsIn()[0]!.text).toBe('Add a tag to order 9001. Approved by Ada. Done.')
  })

  it('a double click counts once and says nothing', async () => {
    const a = await waits()
    const yes = button('Approve')
    await Promise.all([press(yes), press(yes)])
    await press(yes)
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'approved', rev: a.rev + 1 })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'action.answered' AND json_extract(args_json, '$.actionId') = ?").bind(a.id).first('n')).toBe(1)
    expect(whispered()).toEqual([])
    // An answered card that still has its buttons is drawn again.
    expect(w.agent.poked).toContainEqual({ kind: 'slack-card', id: slackCardTask(a.id) })
  })

  it('a button of a card that changed since approves nothing and says so; the new one counts', async () => {
    const a = await waits()
    const old = ['Approve', 'No'].map(button)
    await db.prepare('UPDATE outbox_actions SET rev = rev + 1 WHERE id = ?').bind(a.id).run()
    for (const b of old) await press(b)
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    expect(whispered()).toEqual([1, 2].map(() => ['U0TESTADA1', expect.stringContaining('This card changed')]))
    await show(a.id)
    await press(button('Approve'))
    expect((await rowOf(db, a.id))!.state).toBe('approved')
  })

  it('a yes to a list that grew since covers only what it showed; the rest waits on a card of its own', async () => {
    for (let k = 1; k <= 5; k++) await waits(k)
    const batch = await waits(100)
    const shownFirst = button('Approve')
    expect((await waits(101)).id).toBe(batch.id)
    await press(shownFirst)
    expect(await rowOf(db, batch.id)).toMatchObject({ state: 'approved', approved_upto: 1 })
    expect(await db.prepare("SELECT items_n FROM outbox_actions WHERE kind = 'batch' AND state = 'waiting'").first('items_n')).toBe(1)
  })

  describe('says how many were done', () => {
    /** A list of three, answered, its items ended as `states` and any it lost gone to another card. */
    async function ended(state: 'sending' | 'sent' | 'failed', states: string[], lapsed: string | null = null): Promise<{ text: string; link: Button | undefined }> {
      for (let k = 1; k <= 5; k++) await waits(k)
      const batch = await waits(100)
      for (const k of [101, 102]) await waits(k)
      await db.prepare('UPDATE outbox_actions SET state = ?, approved_upto = 3, approved_by = ?, lapsed_reason = ? WHERE id = ?').bind(state, ASKER, lapsed, batch.id).run()
      for (const [i, s] of states.entries()) {
        const inPart = s === 'in part' ? JSON.stringify({ partial: { sent: ['1'], refused: ['2'], unclear: [] } }) : null
        await db.prepare('UPDATE outbox_items SET state = ?, result_json = ? WHERE action_id = ? AND n = ?').bind(inPart === null ? s : 'sent', inPart, batch.id, i + 1).run()
      }
      const { ts } = w.slack.messages.find(x => JSON.stringify(x.blocks).includes(batch.id))!
      await show(batch.id)
      const m = w.slack.messages.find(x => x.ts === ts)!
      return { text: m.text!.split('Approved by Ada. ')[1]!, link: buttons(m)[0] }
    }
    it.each([
      ['every one', 'sent', ['sent', 'sent', 'sent'], '3 of 3 done.', undefined],
      ['some refused', 'sent', ['sent', 'sent', 'failed'], '2 of 3 done. 1 didn’t go through.', 'See the 1 in Inhouse'],
      ['one refused in part', 'sent', ['sent', 'sent', 'in part'], '2 of 3 done. 1 only in part.', 'Open in Inhouse'],
      ['stopped partway', 'sent', ['sent', 'withdrawn', 'withdrawn'], '1 of 3 done. 2 didn’t run.', 'Open in Inhouse'],
      ['none', 'failed', ['failed', 'failed', 'failed'], '0 of 3 done. 3 didn’t go through.', 'See the 3 in Inhouse'],
    ] as const)('%s', async (_what, state, states, text, link) => {
      const got = await ended(state, [...states])
      expect([got.text, got.link?.text.text]).toEqual([text, link])
    })
    it('stopped with one still on its way: it says the rest is stopped, never that it is going out', async () => {
      expect((await ended('sending', ['sent', 'sending', 'withdrawn'], 'stopped')).text).toBe('The rest is stopped. What’s already on its way still finishes.')
    })

    it('stopped by a person: it says someone stopped the rest, as the card in Inhouse does', async () => {
      const got = await ended('sent', ['sent', 'withdrawn', 'withdrawn'], 'stopped')
      expect([got.text, got.link?.text.text]).toEqual(['1 of 3 done. Someone stopped the rest. 2 didn’t run.', 'Open in Inhouse'])
    })
  })

  it('a fix whose bulk step mostly went out never says that step failed', async () => {
    await fixWorld(db)
    const now = Date.now()
    const card = await cardWith(db, () => now, [tag([1, 2, 3, 4]), tag([9])])
    expect(await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, card.id, { choice: 'approve', ifRev: card.rev, steps: 2 })).toHaveProperty('action')
    await drain(db, card.id, stepHub(db, r => (r.item?.n === 2 ? 'no' : 'ok')).gateway, () => now)
    const [ended] = await cardsOf(db, [(await cardRow(db, card.id))!], { memberId: ASKER, role: 'member' }, now)
    expect(outcomeText(ended!, 'Ada', null)).toBe('Approved by Ada. 0 of 2 steps are done. 1 was only partly done. 1 didn’t run.')
  })

  it('our hold beside another’s is never said as done, and a part that had left is', async () => {
    const a = await waits()
    const part = JSON.stringify({ part: { did: 'held', holds: ['501'], others: true, shipped: true }, ref: 'only part of the order was put on hold' })
    await db.prepare("UPDATE outbox_actions SET state = 'needs_check', approved_by = ?, result_json = ? WHERE id = ?").bind(ASKER, part, a.id).run()
    await show(a.id)
    expect(cardsIn()[0]!.text).toContain('Approved by Ada. Inhouse holds only part of this order. Another app or a person holds some of the rest.')
    expect(cardsIn()[0]!.text).toContain('Part of it had already shipped.')
    expect(cardsIn()[0]!.text).not.toContain('Done')
    expect(buttons().map(b => b.text.text)).toEqual(['Open in Inhouse'])
  })

  it('a hold that’s done says a part had already shipped, alone or as a step of a fix', async () => {
    const a = await waits()
    await db.prepare("UPDATE outbox_actions SET state = 'sent', approved_by = ?, result_json = ? WHERE id = ?").bind(ASKER, JSON.stringify({ ref: 'order 9001 put on hold, part of it had already shipped (hold 501)' }), a.id).run()
    await show(a.id)
    expect(cardsIn()[0]!.text).toContain('Approved by Ada. Done. Part of it had already shipped.')
    expect(buttons().map(b => b.text.text)).toEqual(['Open in Inhouse'])
    const [done] = await cardsOf(db, [(await rowOf(db, a.id))!], { memberId: ASKER, role: 'member' }, Date.now())
    const steps = { items: [{ n: 1, result: 'Sent.' }, { n: 2, result: done!.result }] } as unknown as NonNullable<typeof done>['steps']
    expect(outcomeText({ ...done!, result: 'All 2 steps are done.', steps }, 'Ada', null)).toBe('Approved by Ada. All 2 steps are done. Step 2: part of it had already shipped.')
  })

  it('a change done only in part says which part', async () => {
    const a = await waits()
    await db.prepare("UPDATE outbox_actions SET state = 'sent', approved_by = ?, result_json = ? WHERE id = ?").bind(ASKER, JSON.stringify({ partial: { sent: ['9001'], refused: ['9002'], unclear: [] } }), a.id).run()
    await show(a.id)
    expect(cardsIn()[0]!.text).toContain('Approved by Ada. 1 order went out. 1 order didn’t.')
    expect(buttons().map(b => b.text.text)).toEqual(['Open in Inhouse'])
  })

  it('the app card for a connected tool’s call done only in part says which part, not only Sent.', async () => {
    const a = await waits()
    await db.prepare("UPDATE outbox_actions SET operation = 'mcp.tool.call', scope_json = ?, state = 'sent', approved_by = ?, result_json = ? WHERE id = ?")
      .bind(JSON.stringify({ tool: 'x_send', defHash: 'a'.repeat(64) }), ASKER, JSON.stringify({ partial: { sent: ['9001'], refused: ['9002'], unclear: [] } }), a.id).run()
    const [card] = await cardsOf(db, [(await rowOf(db, a.id))!], { memberId: ASKER, role: 'admin' }, Date.now())
    expect(card!.result).toBe('1 order went out. 1 order didn’t.')
  })

  it('a task put in the trash leaves no button behind, and gets no new card', async () => {
    const a = await waits()
    await db.prepare('UPDATE chats SET deleted_at_ms = 1 WHERE id = ?').bind(CHAT).run()
    await db.prepare("UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, lapsed_reason = 'chat_deleted' WHERE id = ?").bind(a.id).run()
    await show(a.id)
    expect(buttons()).toEqual([])
    // One that was only about to be sent is never sent after its end.
    await db.prepare("UPDATE slack_posts SET ts = NULL, taken_at_ms = 1").run()
    await show(a.id)
    expect(cardsIn()).toHaveLength(1)
    await db.batch([db.prepare('DELETE FROM slack_posts'), db.prepare("UPDATE outbox_actions SET state = 'waiting' WHERE id = ?").bind(a.id)])
    await show(a.id)
    expect(cardsIn()).toHaveLength(1)
  })

  it('a card whose message time was never saved loses its buttons once it is pressed after its change ended', async () => {
    const a = await waits()
    await db.batch([
      db.prepare('DELETE FROM slack_posts WHERE key = ?').bind(`action:${a.id}`),
      db.prepare("UPDATE outbox_actions SET state = 'denied', approved_by = ? WHERE id = ?").bind(ASKER, a.id),
    ])
    await press(button('No'))
    expect(buttons()).toHaveLength(3)
    await show(a.id)
    expect(buttons()).toEqual([])
    expect(cardsIn()[0]!.text).toContain('Ada said no. Nothing changed.')
  })

  it('one that fails on the way asks for another press', async () => {
    const a = await waits()
    w.slack.failNext.set('users.info', 'internal_error')
    await press(button('Approve'))
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    expect(w.slack.whispers).toMatchObject([{ user: 'U0TESTADA1', thread_ts: TS, text: 'That didn’t reach Inhouse. Press it again.' }])
  })
})

describe('who may answer (failure 3)', () => {
  it.each([
    ['someone not linked', 'U0TESTBEN1', 'Link your Slack account first'],
    ['a guest', 'U0TESTGST1', 'only answers full members'],
  ])('%s is told so, and nothing is approved', async (_who, user, words) => {
    const a = await waits()
    for (const label of ['Approve', 'No', 'Change something']) await press(button(label), user)
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    expect(whispered()).toEqual([1, 2, 3].map(() => [user, expect.stringContaining(words)]))
    expect(w.slack.forms).toEqual([])
  })

  it('someone removed from the team is told that, not to link an account, and gets no form', async () => {
    const a = await waits()
    const ben = (await stores.members.get(OTHER))!
    await link('U0TESTBEN1', OTHER)
    expect(await stores.members.remove({ id: OTHER, ifRev: ben.rev }, { actorId: ADMIN, requestId: crypto.randomUUID(), nowMs: Date.now() })).toHaveProperty('ok')
    for (const label of ['Approve', 'Change something']) await press(button(label), 'U0TESTBEN1')
    expect(whispered()).toEqual([1, 2].map(() => ['U0TESTBEN1', expect.stringContaining('You’re not on the team in Inhouse any more.')]))
    expect(w.slack.forms).toEqual([])
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
  })

  it('another person can’t answer for whoever asked, an Admin neither', async () => {
    const a = await waits()
    await link('U0TESTBEN1', ADMIN)
    for (const label of ['Approve', 'No', 'Change something']) await press(button(label), 'U0TESTBEN1')
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    expect(whispered()).toEqual([1, 2, 3].map(() => ['U0TESTBEN1', 'Only the person who asked can answer this one.']))
    expect(w.slack.forms).toEqual([])
  })

  it('a Member can’t answer an Admin’s card; an Admin in the channel can', async () => {
    const a = await waits()
    await db.prepare("UPDATE outbox_actions SET approver_kind = 'admins', approver = 'role:admin', verdict = 'exact' WHERE id = ?").bind(a.id).run()
    await show(a.id)
    expect(JSON.stringify(cardsIn()[0]!.blocks)).toContain('An Admin has to approve this.')
    for (const label of ['Approve', 'No', 'Change something']) await press(button(label))
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    expect(whispered()).toEqual([1, 2, 3].map(() => ['U0TESTADA1', 'Only an Admin can answer this one.']))
    expect(w.slack.forms).toEqual([])
    await link('U0TESTBEN1', ADMIN)
    await press(button('Approve'), 'U0TESTBEN1')
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'approved', approved_by: ADMIN })
  })

  it('a press from another workspace, channel or thread, or not on a button of ours, does nothing', async () => {
    const a = await waits()
    await press(button('Approve'), 'U0TESTADA1', { team: 'T0OTHER001' })
    await press(button('Approve'), 'U0TESTADA1', { channel: 'C0OTHER001' })
    await press(button('Approve'), 'U0TESTADA1', { thread: '1.9' })
    await press({ action_id: 'card_yes', value: 'not ours' })
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
  })
})

describe('what is only approved in Inhouse (failure 4)', () => {
  it.each([
    ['a refund', { operation: 'shopify.refund.create' }, 'A refund is waiting for you.'],
    ['a connected tool’s call', { operation: 'mcp.tool.call', args_json: JSON.stringify({ tool: 'x_send', arguments: {} }), scope_json: JSON.stringify({ tool: 'x_send', defHash: 'a'.repeat(64) }) }, 'A change in Shopify (Store A) is waiting for you.'],
  ])('%s shows only that it waits, and a made-up press approves nothing', async (_what, set, text) => {
    const a = await waits()
    const yes = button('Approve'), change = button('Change something')
    for (const [k, v] of Object.entries(set)) await db.prepare(`UPDATE outbox_actions SET ${k} = ? WHERE id = ?`).bind(v, a.id).run()
    await show(a.id)
    expect(cardsIn()[0]!.text).toBe(text)
    expect(JSON.stringify(cardsIn()[0]!.blocks)).not.toMatch(/9001|vip/)
    expect(buttons()).toMatchObject([{ text: { text: 'Review in Inhouse' }, url: `https://inhouse.example.com/#/chats/${CHAT}` }])
    await press(yes)
    await press(change)
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    expect(w.slack.forms).toEqual([])
    expect(whispered()).toEqual([1, 2].map(() => ['U0TESTADA1', expect.stringContaining('approved in Inhouse')]))
  })
})

describe('a waiting card past a limit (failure 7)', () => {
  const limit = (unitsMax: number) => db.prepare("UPDATE permission_ceiling SET units_max = ? WHERE operation = 'shopify.order.tag_add'").bind(unitsMax).run()
  const labels = () => buttons().map(b => b.text.text)
  const said = () => JSON.stringify(cardsIn().at(-1)!.blocks)

  it.each([
    ['one change', 'Approve', async () => (await waits()).id],
    ['a list', 'Approve', async () => {
      for (let k = 1; k <= 5; k++) await waits(k)
      return (await waits(100)).id
    }],
    ['a fix of several steps', 'Approve all 2 steps', async () => {
      await fixWorld(db)
      await db.prepare('UPDATE slack_threads SET chat_id = ?').bind(FIX).run()
      const { id } = await cardWith(db, Date.now, [tag([1, 2]), tag([9])])
      await show(id)
      return id
    }],
  ])('%s says why and offers no Approve, one drawn before is refused with why, and Approve is back once the limit is raised', async (_what, yes, make) => {
    const id = await make()
    const before = button(yes)
    expect(labels()).toEqual([yes, 'No', 'Change something'])
    await limit(0)
    await press(before)
    expect((await cardRow(db, id))!.state).toBe('waiting')
    expect(whispered()).toEqual([['U0TESTADA1', LAPSE_TEXT.over_limit.replaceAll('>', '&gt;')]])
    expect(w.agent.poked).toEqual([{ kind: 'slack-card', id: slackCardTask(id) }])
    await show(id)
    expect(said()).toContain(LAPSE_TEXT.over_limit)
    expect(labels()).toEqual(['No', 'Change something', 'Open in Inhouse'])
    await limit(50)
    await show(id)
    expect(said()).not.toContain(LAPSE_TEXT.over_limit)
    expect(labels()).toEqual([yes, 'No', 'Change something'])
    await press(button(yes))
    expect((await cardRow(db, id))!.state).toBe('approved')
  })

  it('No still declines it', async () => {
    const a = await waits()
    await limit(0)
    await show(a.id)
    await press(button('No'))
    expect((await rowOf(db, a.id))!.state).toBe('denied')
  })

  it('follows what the card says and nothing else, on every kind', async () => {
    const card = (await cardsOf(db, [await waits()], { memberId: ASKER, role: 'admin' }, Date.now()))[0]!
    const lapsed = 'No code may take more than 20% off now, so it can’t be approved as it is.'
    const drawn = (o: Partial<typeof card>, can: Partial<typeof card.can>, more: { appOnly?: string; answerable?: boolean } = {}) => {
      const m = cardMessage({ card: { ...card, ...o, can: { ...card.can, ...can } }, came: null, appOnly: more.appOnly ?? null, who: 'Ada', origin: 'https://inhouse.example.com', chatId: CHAT, answerable: more.answerable ?? true })
      return { labels: buttons(m as unknown as Parameters<typeof buttons>[0]).map(b => b.text.text), says: JSON.stringify(m.blocks).includes(o.lapsed ?? lapsed) }
    }
    const no = { approve: false, allowOnce: false, alwaysAllow: false }
    const batch = { itemCount: 12, firstLines: ['Order 9001: add “vip”'], firstRows: [], totals: { records: 12, units: 12, unitsLabel: 'units' } }
    expect(drawn({ kind: 'exact', lapsed }, no)).toEqual({ labels: ['No', 'Change something', 'Open in Inhouse'], says: true })
    expect(drawn({ kind: 'exact', lapsed, batch }, no)).toEqual({ labels: ['No', 'Change something', 'See them all in Inhouse'], says: true })
    // A card whose time is up, before the sweep ends it: no answer of any kind works.
    expect(drawn({}, { ...no, deny: false })).toEqual({ labels: ['Open in Inhouse'], says: false })
    // One sent back for another reason says it too, and can be approved.
    expect(drawn({ kind: 'exact', lapsed: LIMIT_RAISED_TEXT }, { ...no, approve: true })).toEqual({ labels: ['Approve', 'No', 'Change something'], says: true })
    // Without an answer in this thread, and for what is only answered in Inhouse, the reason shows beside the one link.
    expect(drawn({ lapsed }, no, { answerable: false })).toEqual({ labels: ['Open in Inhouse'], says: true })
    expect(drawn({ lapsed }, no, { appOnly: 'A refund' })).toEqual({ labels: ['Review in Inhouse'], says: true })
  })
})

describe('No, and a change (failure 5)', () => {
  it('No declines it, and the card says who', async () => {
    const a = await waits()
    await press(button('No'))
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'denied', change_note: null })
    await show(a.id)
    expect(cardsIn()[0]!.text).toBe('Add a tag to order 9001. Ada said no. Nothing changed.')
  })

  it('Change something asks what, then sends the card back with it', async () => {
    const a = await waits()
    await press(button('Change something'))
    expect(w.slack.forms).toMatchObject([{ trigger_id: '1.2.abc', view: { type: 'modal', callback_id: 'card_change_form' } }])
    const { view } = w.slack.forms[0]!
    expect(await (await send(view, '  ')).json()).toMatchObject({ response_action: 'errors', errors: { note: expect.any(String) } })
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
    const res = await send(view, 'Use the tag wholesale')
    expect([res.status, await res.text()]).toEqual([200, ''])
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'denied', change_note: 'Use the tag wholesale', change_note_by: ASKER })
    await show(a.id)
    expect(cardsIn()[0]!.text).toBe('Add a tag to order 9001. Ada asked for a change. Nothing changed yet.')
  })

  it('opens the form before it asks Slack anything, so a slow Slack can’t outlast the three seconds it takes one in', async () => {
    await waits()
    w.slack.requests.length = 0
    await press(button('Change something'))
    expect(w.slack.requests.map(r => r.method)).toEqual(['views.open', 'users.info', 'conversations.info'])
    expect(whispered()).toEqual([])
  })

  it('a form that is up is never followed by “press it again” when Slack then fails to say who pressed', async () => {
    await waits()
    w.slack.failNext.set('users.info', 'internal_error')
    await press(button('Change something'))
    expect(w.slack.forms).toHaveLength(1)
    expect(whispered()).toEqual([])
  })

  it.each([
    ['whoever pressed is only a guest in Slack since', 'only answers full members', () => { w.slack.users.get('U0TESTADA1')!.is_restricted = true }],
    ['another company reads the channel since', 'shared with another company', () => { w.slack.channels.get(CH)!.is_ext_shared = true }],
  ])('when %s, they are told so beside the form, and sending it changes nothing', async (_what, text, change) => {
    const a = await waits()
    change()
    await press(button('Change something'))
    expect(w.slack.forms).toHaveLength(1)
    await send(w.slack.forms[0]!.view, 'Use the tag wholesale')
    expect(whispered()).toEqual([1, 2].map(() => ['U0TESTADA1', expect.stringContaining(text)]))
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
  })

  it('asks for no change of a card that has changed, expired or been answered, and says a change that came too late wasn’t taken', async () => {
    const a = await waits()
    const change = button('Change something')
    await press(change)
    await db.prepare('UPDATE outbox_actions SET rev = rev + 1 WHERE id = ?').bind(a.id).run()
    await press(change)
    await db.prepare('UPDATE outbox_actions SET rev = rev - 1, expires_at_ms = 1 WHERE id = ?').bind(a.id).run()
    await press(change)
    await db.prepare("UPDATE outbox_actions SET state = 'denied' WHERE id = ?").bind(a.id).run()
    await press(change)
    await send(w.slack.forms[0]!.view, 'Use the tag wholesale')
    expect(w.slack.forms).toHaveLength(1)
    expect(whispered().map(x => x[1])).toEqual([expect.stringContaining('This card changed'), expect.stringContaining('has expired'), expect.stringContaining('answered before your change')])
  })

  it('a form someone else sends changes nothing', async () => {
    const a = await waits()
    await press(button('Change something'))
    await link('U0TESTBEN1', OTHER)
    await send(w.slack.forms[0]!.view, 'Refund it all', 'U0TESTBEN1')
    expect((await rowOf(db, a.id))!.state).toBe('waiting')
  })
})

it('a change made while the card is being sent is shown after it, never under it (failure 6)', async () => {
  const a = await waits()
  await runInDurableObject(brandAgent(env), async (_i, s) => {
    const { sql } = s.storage
    createDueTasksTable(sql)
    let gen = 1000
    const scheduler = {
      schedule: (t: { id: string; kind: string; dueAtMs: number; payload?: unknown }) => void sql.exec("INSERT OR REPLACE INTO due_tasks (id, kind, gen, due_at_ms, payload_json, attempts, state) VALUES (?, ?, ?, ?, ?, 0, 'ready')", t.id, t.kind, ++gen, t.dueAtMs, JSON.stringify(t.payload)),
      ensure: () => {}, cancel: (id: string) => void sql.exec('DELETE FROM due_tasks WHERE id = ?', id),
    }
    const due = () => sql.exec<{ due_at_ms: number }>('SELECT due_at_ms FROM due_tasks WHERE id = ?', slackCardTask(a.id)).toArray()
    // Slack holds the first edit until it's let go.
    const hub = w.env.HUB_DELIVERY as unknown as { slackBot(scope: unknown, call: { do: string }): Promise<unknown> }
    let edits = 0
    const gate = () => { let open = () => {}; const shut = new Promise<void>(r => { open = r }); return { open: () => open(), shut } }
    const first = gate(), begun = gate()
    const HUB_DELIVERY = { slackBot: async (scope: unknown, call: { do: string }) => {
      if (call.do === 'edit' && ++edits === 1) { begun.open(); await first.shut }
      return hub.slackBot(scope, call)
    } }
    const after: Promise<unknown>[] = []
    const ctx = { env: { ...w.env, HUB_DELIVERY } as unknown as Env, sql, scheduler, nowMs: Date.now(), waitUntil: (p: Promise<unknown>) => void after.push(p) } as unknown as TaskContext
    const task = { id: slackCardTask(a.id), kind: SLACK_CARD_KIND, gen: 1, dueAtMs: 1, attempts: 0, payload: { tries: 0 } }
    await db.prepare("UPDATE outbox_actions SET state = 'approved', approved_by = ?, rev = rev + 1 WHERE id = ?").bind(ASKER, a.id).run()
    await slackCard(task, ctx)
    await begun.shut
    await db.prepare("UPDATE outbox_actions SET state = 'sent', rev = rev + 1 WHERE id = ?").bind(a.id).run()
    await slackCard(task, ctx)
    expect(edits).toBe(1)
    first.open()
    await Promise.all(after.splice(0))
    expect(cardsIn()[0]!.text).toContain('It’s going out now.')
    expect(due()).toHaveLength(1)
    await slackCard(task, ctx)
    await Promise.all(after.splice(0))
    expect(cardsIn()[0]!.text).toBe('Add a tag to order 9001. Approved by Ada. Done.')
    expect(due()).toEqual([])
    w.slack.failNext.set('chat.update', 'internal_error')
    await slackCard(task, ctx)
    await Promise.all(after.splice(0))
    expect(due()).toHaveLength(1)
    scheduler.cancel(task.id)
  })
})

it('a list that gains a change, and what a yes left over, reach their cards in the thread (failures 1 and 2)', () => inAgent(async h => {
  const chat = `c_cards_${crypto.randomUUID().slice(0, 8)}`
  await d1Chat(chat, ASKER)
  const t = await h.submit(chat, 'slack_1763900000_000100', { member: ASKER })
  if ('refused' in t) throw new Error('refused')
  await settle()
  let broken = false
  const flaky = new Proxy(db, { get: (t, k) => (k === 'prepare' ? (q: string) => { if (broken && q.includes('moved_from')) throw new Error('D1 is away'); return t.prepare(q) } : (Reflect.get(t, k) as () => unknown).bind(t)) })
  const asks = new Asks({ sql: h.sql, scheduler: h.sched, db: flaky, core: h.core, deps: { texts: ACTION_TEXTS, settings: async () => ({}) as never, defaultSettings: async () => ({}) as never }, now: () => h.clock.now })
  const propose = async (order: number) => {
    const r = await outbox(db, () => h.clock.now).request(
      requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: t.runId, turnId: t.turnId, toolUseId: `toolu_${order}` } }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
    if (r.outcome === 'refused') throw new Error(r.reason)
    return r.action.id
  }
  const drawn = async (id: string) => {
    h.sql.exec('DELETE FROM due_tasks')
    await asks.deliver(id)
    return h.sql.exec<{ id: string }>("SELECT id FROM due_tasks WHERE kind = 'slack-card' OR kind = 'action-deliver' ORDER BY id").toArray().map(x => x.id)
  }
  for (let k = 1; k <= 5; k++) await propose(k)
  const batch = await propose(100)
  expect(await drawn(batch)).toEqual([slackCardTask(batch)])
  expect(await propose(101)).toBe(batch)
  expect(await drawn(batch)).toEqual([slackCardTask(batch)])
  await db.prepare("UPDATE outbox_actions SET state = 'approved', rev = rev + 1 WHERE id = ?").bind(batch).run()
  const rest = await propose(102)
  await db.prepare('UPDATE outbox_items SET moved_from = ? WHERE action_id = ?').bind(batch, rest).run()
  // A read that fails on the way is made again: the revision isn't seen until both cards are on their way.
  broken = true
  await expect(asks.deliver(batch)).rejects.toThrow()
  broken = false
  expect(await drawn(batch)).toEqual([deliverTaskId(rest), slackCardTask(batch)].sort())
}))
