// Today over a fake `fetch` (routes 57 and 58). Ways it could show a person the wrong thing, written down first:
//  - a card set aside that stays on screen, or leaves and doesn't come back on a refusal, or an Undo that doesn't bring it back
//    where it was;
//  - a write that sends a rev it doesn't hold (the first sends 0, the next the record's rev, even before the first answers);
//  - a conflict that loses the server's record, or a stale card that stays after the server says it's hidden;
//  - `declined` or a card the client doesn't hold sent to the server;
//  - the hidden cards' records not in `state.setAside`, or a card whose snooze ended counted as hidden.
import { describe, expect, test } from 'vitest'
import type { AddCheckRule } from '../../../shared/contract/check-rules'
import { SEVERITIES } from '../../../shared/contract/today-kinds'
import { reloadHeld } from '../../release'
import { HttpAgent } from './client'
import { TodayAnswerReadSchema } from './schemas'
import { iso, reads, refusal, server } from './testing/fake-server'
import type { Routes } from './testing/fake-server'

const card = (id: string, title = id) => ({
  id: `p_${id.padEnd(22, 'x')}`, sev: 'red', area: 'Orders', title, sub: 's', logos: ['shopify'], cost: { minor: 0, currency: 'USD' }, costNote: '', next: 'n', doneText: 'Nothing done yet',
  found: [], sources: [], draft: { title: 'n', lines: [], cta: 'Approve' }, draftedAt: iso(1000),
})
const ID = (k: string) => card(k).id
const rec = (reason: 'snoozed' | 'dismissed' | 'done' | null, rev: number) => ({ reason, at: iso(2000), by: 'm_me', loggedAt: iso(2000), rev })
async function loaded(routes: Routes) {
  const s = server(routes)
  const agent = new HttpAgent({ fetch: s.fetch, now: () => 10_000 })
  await agent.whenLoaded()
  return { agent, ...s }
}
const puts = (calls: { method: string; path: string; body?: string }[], id: string) => calls.filter(c => c.method === 'PUT' && c.path === `/api/today/${id}/aside`).map(c => JSON.parse(c.body ?? '{}'))
const ids = (agent: HttpAgent) => agent.read().problems.map(p => p.id)

describe('reading Today', () => {
  test('a key a newer server adds to a card or its reorder sum is dropped, wherever the card is listed', () => {
    const line = {
      variantId: 'v', sku: null, title: 'Cap', supplier: null, deliveryDays: null, minOrder: null, packSize: null, unitCost: null, sold: 20, available: 4, onWay: 0, daysLeft: 0,
      runOut: '2026-11-16', orderBy: null, need: null, quantity: null, cost: null, missing: [], overdue: { order: 1, expectedOn: '2026-11-10' },
    }
    const reorder = { today: '2026-11-16', readAt: iso(1000), soldDays: 14, coverDays: 30, lines: [line], total: 1 }
    const newer = { ...card('a'), extra: 1, reorder: { ...reorder, extra: 1, lines: [{ ...line, extra: 1, overdue: { ...line.overdue, extra: 1 } }] } }
    const read = TodayAnswerReadSchema.parse({ items: [newer], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null, handled: [{ item: newer, aside: rec('done', 1) }], previous: [newer] })
    for (const p of [read.items[0], read.handled[0]?.item, read.previous[0]]) expect(p).toStrictEqual({ ...card('a'), reorder })
    // A sum with the days an item could sell arrives under its other name, and the screens read it where they always do.
    const short = { ...reorder, lines: [{ ...line, days: 4 }] }
    expect(TodayAnswerReadSchema.parse({ items: [{ ...card('a'), reorderShort: short }], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null }).items).toStrictEqual([{ ...card('a'), reorder: short }])
  })

  test('the low stock card\'s days of stock are read, and ones that don\'t read leave the card without them', () => {
    const read = (stockDays: unknown) => TodayAnswerReadSchema.parse({ items: [{ ...card('a'), stockDays }], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null }).items[0]!
    expect(read([{ date: '2026-11-15', left: 4, later: 1 }]).stockDays).toEqual([{ date: '2026-11-15', left: 4 }])
    for (const broken of ['none', [{ date: 'Monday', left: 4 }], [{ date: '2026-11-15', left: -4 }], [null], Array.from({ length: 16 }, (_, i) => ({ date: `2026-11-${i + 10}`, left: 4 }))]) {
      const { stockDays, ...rest } = read(broken)
      expect([stockDays, rest]).toEqual([undefined, card('a')])
    }
  })

  test('the cards in the server\'s order; the records of the hidden ones are state.setAside; a snooze that ended is not hidden', async () => {
    const { agent } = await loaded(reads({ today: { items: [card('a'), card('b')], aside: { [ID('gone')]: rec('dismissed', 2), [ID('a')]: rec('snoozed', 1) }, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }))
    expect(ids(agent)).toEqual([ID('a'), ID('b')])
    expect(agent.read().resources.problems).toEqual({ status: 'ready' })
    // `a` is listed, so its old snooze doesn't hide it; `gone` is not listed, so its record does.
    expect(Object.keys(agent.getSnapshot().setAside)).toEqual([ID('gone')])
    expect(agent.getSnapshot().setAside[ID('gone')]).toMatchObject({ reason: 'dismissed', by: 'm_me' })
  })
  test('a newer server\'s extra keys (answer, card, record, check, summary) are dropped, not refused: a tab open across a deploy still reads Today', async () => {
    const extra = { later: 1 }
    const summary = {
      tool: 'shopify', asOf: iso(5000), sales: { total: { minor: 100, currency: 'USD' }, previous: null, ...extra }, waiting: { count: 1, oldestPaidAt: null, ...extra },
      refunds: { total: { minor: 0, currency: 'USD' }, shareOfSales: 0, ...extra }, ...extra,
    }
    const { agent } = await loaded(reads({ today: { items: [{ ...card('a'), ...extra }], aside: { [ID('gone')]: { ...rec('dismissed', 2), ...extra } }, newAt: {}, check: { lastAt: null, nextAt: null, ...extra }, summary, ...extra } }))
    expect(agent.read().resources.problems).toEqual({ status: 'ready' })
    expect(ids(agent)).toEqual([ID('a')])
    expect(agent.read().problems[0]).not.toHaveProperty('later')
    expect(agent.getSnapshot().setAside[ID('gone')]).not.toHaveProperty('later')
  })
  test('route 57\'s summary is Today\'s figures (Today build 2, PR 3); none from the server is none on screen', async () => {
    const summary = {
      tool: 'shopify' as const, asOf: iso(5000), sales: { total: { minor: 12_345, currency: 'USD' }, previous: { minor: 10_000, currency: 'USD' } },
      waiting: { count: 2, oldestPaidAt: iso(4000) }, refunds: null,
    }
    let n = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/today': () => ({ body: { items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: ++n === 1 ? summary : null } }) })
    expect(agent.read().todaySummary).toEqual(summary)
    await agent.retry('problems')
    expect(agent.read().todaySummary).toBeNull()
  })
  test('the scene fields reach read().todayScene, a newer server\'s extra keys dropped at every level; a server without them is nothing to show', async () => {
    const extra = { later: 1 }
    const pick = { id: 'lead:sales-change', kind: 'lead', tool: 'shopify', tag: 'Shopify', question: 'Q?', fact: 'F.', minutes: 1, icon: null, schedule: null }
    const scene = {
      handled: [{ item: card('h'), aside: { ...rec('done', 1), ...extra }, ...extra }],
      previous: [card('p')],
      progress: { startedAt: iso(3000), found: 1, sources: [{ tool: 'shopify', label: 'Orders', reads: '214 orders', state: 'done', ...extra }], ...extra },
      receipt: [{ key: 'late-orders', label: 'Paid orders waiting to ship', state: 'clear', note: null, ...extra }],
      skippedTool: 'shopify',
      picks: { sets: [[{ ...pick, ...extra }]], fromRun: 'run', ...extra },
    }
    let n = 0
    const base = { items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null }
    const { agent } = await loaded({ ...reads(), 'GET /api/today': () => ({ body: ++n === 1 ? { ...base, ...scene } : base }) })
    const read = agent.read().todayScene
    expect(read.handled.map(h => [h.item.id, h.aside.reason])).toEqual([[ID('h'), 'done']])
    expect(read.handled[0]).not.toHaveProperty('later')
    expect(read.handled[0]!.aside).not.toHaveProperty('later')
    expect(read.previous.map(p => p.id)).toEqual([ID('p')])
    expect(read.progress).toEqual({ startedAt: iso(3000), found: 1, sources: [{ tool: 'shopify', label: 'Orders', reads: '214 orders', state: 'done' }] })
    expect(read.receipt).toEqual([{ key: 'late-orders', label: 'Paid orders waiting to ship', state: 'clear', note: null }])
    expect(read.skippedTool).toBe('shopify')
    expect(read.picks).toEqual({ sets: [[pick]], fromRun: 'run' })
    await agent.retry('problems')
    expect(agent.read().todayScene).toEqual({ handled: [], previous: [], progress: null, receipt: null, skippedTool: null, picks: null })
  })
  test("the check's times, new finds, moves to Now, skipped tools, run time and stop point reach the page; an unknown reason or key never fails it", async () => {
    const skipped = { tool: 'klaviyo', name: 'Klaviyo', reason: 'login_expired', areaNote: 'n', at: iso(4000) }
    const body = {
      items: [{ ...card('a'), runChatId: 'rc_1' }], aside: {}, newAt: { [ID('a')]: iso(3000) }, check: { lastAt: iso(4000), nextAt: iso(9000) }, summary: null, escalatedIds: [ID('a')],
      handled: [], previous: [], progress: null, receipt: null, skippedTool: 'klaviyo', picks: null,
      skippedTools: [skipped, { ...skipped, tool: 'gorgias', name: 'Gorgias', reason: 'a_newer_reason' }], durationMs: 180_000, stoppedMeta: { failedStep: 'shipbob:shipments', readAreas: ['orders'], later: 1 },
    }
    let n = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/today': () => ({ body: ++n === 1 ? body : { items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }) })
    const first = agent.read()
    expect(first.resources.problems).toEqual({ status: 'ready' })
    expect(first.todayCheck).toEqual({ lastAt: iso(4000), nextAt: iso(9000), newAt: { [ID('a')]: iso(3000) }, escalatedIds: [ID('a')] })
    expect(first.todayScene.skippedTools?.map(t => [t.tool, t.reason])).toEqual([['klaviyo', 'login_expired'], ['gorgias', 'not_read']])
    expect(first.todayScene).toMatchObject({ durationMs: 180_000, stoppedMeta: { failedStep: 'shipbob:shipments', readAreas: ['orders'] } })
    expect(first.problems[0]?.runChatId).toBe('rc_1')
    await agent.retry('problems')
    expect(agent.read().todayCheck).toEqual({ lastAt: null, nextAt: null, newAt: {}, escalatedIds: [] })
  })
  test("a newer server's kinds, areas, tools and icons degrade instead of failing Today: a tab open across a deploy or a rollback still reads it", async () => {
    const pick = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'topic', tool: null, tag: 'Stock', question: 'Q?', fact: 'F.', minutes: 1, icon: 'box', schedule: null, ...over })
    const later = {
      items: [{ ...card('a'), area: 'Ads', sev: 'violet', band: 'today' }], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null },
      summary: { tool: 'stripe', asOf: iso(5000), sales: null, waiting: null, refunds: null },
      handled: [], previous: [], progress: null, skippedTool: 'klaviyo',
      receipt: [{ key: 'late-orders', label: 'Paid orders waiting to ship', state: 'clear', note: null }, { key: 'ad-spend-spike', label: 'Ad spend spikes', state: 'clear', note: null }],
      picks: { sets: [[pick('topic:stock', { icon: 'rocket' }), pick('agent:ads', { kind: 'agent', tool: 'meta-ads' }), pick('lead:ads', { kind: 'lead', tool: 'meta-ads', icon: null })], [pick('agent:only', { kind: 'agent' })]], fromRun: 'run' },
    }
    let n = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/today': () => ({ body: ++n === 1 ? later : { ...later, picks: { ...later.picks, sets: [[pick('agent:only', { kind: 'agent' })]] } } }) })
    expect(agent.read().resources.problems).toEqual({ status: 'ready' })
    // A finding's area this build doesn't know is drawn as given.
    expect(agent.read().problems.map(p => [p.id, p.area, p.sev])).toEqual([[ID('a'), 'Ads', 'violet']])
    // Another tool's figures are none (this build labels the figures as the Shopify store's); a skipped tool names itself.
    expect(agent.read().todaySummary).toBeNull()
    const scene = agent.read().todayScene
    expect(scene.skippedTool).toBe('klaviyo')
    expect(scene.receipt?.map(r => r.key)).toEqual(['late-orders'])
    // A card of an unknown kind is left out (a set left empty goes); an unknown icon is none, the card's default glyph; an unknown tool stays.
    expect(scene.picks).toEqual({ sets: [[pick('topic:stock', { icon: null }), pick('lead:ads', { kind: 'lead', tool: 'meta-ads', icon: null })]], fromRun: 'run' })
    await agent.retry('problems')
    expect(agent.read().resources.problems).toEqual({ status: 'ready' })
    expect(agent.read().todayScene.picks).toBeNull()
  })
  test("a receipt keeps every tool's rows this build knows (Stripe, ShipBob, not only Shopify's) and still drops a newer build's key", () => {
    const row = (key: string) => ({ key, label: key, state: 'clear', note: null })
    const answer = {
      items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null,
      receipt: [row('late-orders'), row('dispute-deadline'), row('fulfillment-exceptions'), row('some-future-kind')],
    }
    expect(TodayAnswerReadSchema.parse(answer).receipt?.map(r => r.key)).toEqual(['late-orders', 'dispute-deadline', 'fulfillment-exceptions'])
  })
  test('a failed read is told by its resource, and retry reads again', async () => {
    let n = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/today': () => (++n === 1 ? refusal(503, 'unavailable') : { body: { items: [card('a')], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }) })
    expect(agent.read().resources.problems).toMatchObject({ status: 'error', error: 'unavailable' })
    await agent.retry('problems')
    expect(ids(agent)).toEqual([ID('a')])
  })
})

describe('setting a card aside', () => {
  const start = (extra: Routes = {}) => loaded({ ...reads({ today: { items: [card('a'), card('b'), card('c')], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }), ...extra })

  test('asking shares only the flag and keeps it after confirmation', async () => {
    const { agent, calls } = await start({ [`PUT /api/today/${ID('b')}/aside`]: { body: { ...rec('done', 1), asked: true } } })
    const done = agent.setAside(ID('b'), 'done', true)
    expect(agent.getSnapshot().setAside[ID('b')]?.asked).toBe(true)
    await done
    expect(puts(calls, ID('b'))).toEqual([{ reason: 'done', asked: true, ifRev: 0 }])
    expect(agent.getSnapshot().setAside[ID('b')]?.asked).toBe(true)
  })

  test('a snooze leaves at once, sends rev 0, and keeps the record the server answered', async () => {
    const { agent, calls } = await start({ [`PUT /api/today/${ID('b')}/aside`]: { body: rec('snoozed', 1) } })
    const done = agent.setAside(ID('b'), 'snoozed')
    expect(ids(agent)).toEqual([ID('a'), ID('c')])
    expect(agent.getSnapshot().setAside[ID('b')]).toMatchObject({ reason: 'snoozed' })
    await done
    expect(puts(calls, ID('b'))).toEqual([{ reason: 'snoozed', ifRev: 0 }])
    expect(agent.getSnapshot().setAside[ID('b')]).toMatchObject({ reason: 'snoozed', by: 'm_me' })
  })

  test('a done leaves at once and sends done', async () => {
    const { agent, calls } = await start({ [`PUT /api/today/${ID('a')}/aside`]: { body: rec('done', 1) } })
    const done = agent.setAside(ID('a'), 'done')
    expect(ids(agent)).toEqual([ID('b'), ID('c')])
    await done
    expect(puts(calls, ID('a'))).toEqual([{ reason: 'done', ifRev: 0 }])
    expect(agent.getSnapshot().setAside[ID('a')]).toMatchObject({ reason: 'done', by: 'm_me' })
  })

  test('a newer server\'s extra key on the set-aside answer is dropped, not refused (Fable\'s low on #939)', async () => {
    const { agent } = await start({ [`PUT /api/today/${ID('b')}/aside`]: { body: { ...rec('snoozed', 1), later: 1 } } })
    await agent.setAside(ID('b'), 'snoozed')
    expect(ids(agent)).toEqual([ID('a'), ID('c')])
    expect(agent.getSnapshot().setAside[ID('b')]).toMatchObject({ reason: 'snoozed', by: 'm_me' })
    expect(agent.getSnapshot().setAside[ID('b')]).not.toHaveProperty('later')
  })

  test('an Undo before the first write answered waits, sends the rev the answer gave, and puts the card back where it was', async () => {
    const { agent, calls } = await start({ [`PUT /api/today/${ID('b')}/aside`]: (req: { body?: string }) => ({ body: JSON.parse(req.body ?? '{}').reason === null ? rec(null, 2) : rec('dismissed', 1) }) })
    const first = agent.setAside(ID('b'), 'dismissed')
    const back = agent.setAside(ID('b'), null)
    expect(ids(agent)).toEqual([ID('a'), ID('b'), ID('c')])
    await Promise.all([first, back])
    expect(puts(calls, ID('b'))).toEqual([{ reason: 'dismissed', ifRev: 0 }, { reason: null, ifRev: 1 }])
    expect(ids(agent)).toEqual([ID('a'), ID('b'), ID('c')])
    expect(agent.getSnapshot().setAside).toEqual({})
  })

  test('a refusal puts the card back; a conflict takes the server\'s record and reads Today again', async () => {
    const refused = await start({ [`PUT /api/today/${ID('a')}/aside`]: refusal(503, 'unavailable') })
    await expect(refused.agent.setAside(ID('a'), 'dismissed')).rejects.toMatchObject({ code: 'unavailable' })
    expect(ids(refused.agent)).toEqual([ID('a'), ID('b'), ID('c')])
    expect(refused.agent.getSnapshot().setAside).toEqual({})

    let reads2 = 0
    const conflict = await loaded({
      ...reads(),
      'GET /api/today': () => ({ body: ++reads2 === 1 ? { items: [card('a'), card('b')], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } : { items: [card('b')], aside: { [ID('a')]: rec('dismissed', 4) }, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }),
      [`PUT /api/today/${ID('a')}/aside`]: refusal(409, 'conflict', { current: rec('dismissed', 4) }),
    })
    await expect(conflict.agent.setAside(ID('a'), 'snoozed')).rejects.toMatchObject({ code: 'conflict' })
    await new Promise<void>(done => { const off = conflict.agent.subscribe(() => { if (ids(conflict.agent).length === 1) { off(); done() } }) })
    expect(ids(conflict.agent)).toEqual([ID('b')])
    expect(conflict.agent.getSnapshot().setAside[ID('a')]).toMatchObject({ reason: 'dismissed' })
  })

  test('the next write on a card carries the rev the server last gave', async () => {
    const { agent, calls } = await loaded({
      ...reads({ today: { items: [card('a')], aside: { [ID('a')]: rec(null, 7) }, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }),
      [`PUT /api/today/${ID('a')}/aside`]: { body: rec('dismissed', 8) },
    })
    await agent.setAside(ID('a'), 'dismissed')
    expect(puts(calls, ID('a'))).toEqual([{ reason: 'dismissed', ifRev: 7 }])
  })

  test('declined is refused without a request, and a card the client doesn\'t hold is not found', async () => {
    const { agent, calls } = await start()
    const declined = agent.setAside(ID('a'), 'declined')
    // Nothing hides while it is refused: the cards and the records are as they were the moment it is called.
    expect(ids(agent)).toEqual([ID('a'), ID('b'), ID('c')])
    expect(agent.getSnapshot().setAside).toEqual({})
    await expect(declined).rejects.toBeDefined()
    await expect(agent.setAside('p_nobodyxxxxxxxxxxxxxxxx', 'snoozed')).rejects.toMatchObject({ code: 'not_found' })
    expect(calls.filter(c => c.method === 'PUT')).toEqual([])
    expect(ids(agent)).toEqual([ID('a'), ID('b'), ID('c')])
  })

  test('an Undo of a card set aside before a reload (not held) reads Today again to bring it back', async () => {
    let reads2 = 0
    const { agent, calls } = await loaded({
      ...reads(),
      'GET /api/today': () => ({ body: ++reads2 === 1 ? { items: [card('b')], aside: { [ID('a')]: rec('dismissed', 3) }, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } : { items: [card('a'), card('b')], aside: { [ID('a')]: rec(null, 4) }, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }),
      [`PUT /api/today/${ID('a')}/aside`]: { body: rec(null, 4) },
    })
    expect(ids(agent)).toEqual([ID('b')])
    await agent.setAside(ID('a'), null)
    expect(puts(calls, ID('a'))).toEqual([{ reason: null, ifRev: 3 }])
    expect(ids(agent)).toEqual([ID('a'), ID('b')])
    expect(agent.getSnapshot().setAside).toEqual({})
  })
})

describe('the handled list keeps in step with a set-aside', () => {
  const today = (items: unknown[], aside: Record<string, unknown> = {}, handled: unknown[] = []) => ({ items, aside, handled, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null })
  const handledOf = (agent: HttpAgent) => agent.read().todayScene.handled.map(h => [h.item.id, h.aside.reason, h.aside.rev])
  const status = { ...card('s'), id: 'p_check_2026-06-01_failed_xxxxxxxxxxxxxxxxxxxxxx' }

  test('a done joins it at once and takes the record the server answered; a status card set aside never does', async () => {
    const { agent } = await loaded({
      ...reads({ today: today([card('a'), status]) }),
      [`PUT /api/today/${ID('a')}/aside`]: { body: rec('done', 1) },
      [`PUT /api/today/${status.id}/aside`]: { body: rec('dismissed', 1) },
    })
    const done = agent.setAside(ID('a'), 'done')
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 0]])
    await done
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 1]])
    await agent.setAside(status.id, 'dismissed')
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 1]])
  })

  test('a refused set-aside leaves it; a refused Undo puts the item back in it', async () => {
    const { agent } = await loaded({
      ...reads({ today: today([card('b')], { [ID('a')]: rec('done', 1) }, [{ item: card('a'), aside: rec('done', 1) }]) }),
      [`PUT /api/today/${ID('b')}/aside`]: refusal(503, 'unavailable'),
      [`PUT /api/today/${ID('a')}/aside`]: refusal(503, 'unavailable'),
    })
    const hide = agent.setAside(ID('b'), 'snoozed')
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 1], [ID('b'), 'snoozed', 0]])
    await expect(hide).rejects.toMatchObject({ code: 'unavailable' })
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 1]])
    const back = agent.setAside(ID('a'), null)
    expect(handledOf(agent)).toEqual([])
    await expect(back).rejects.toMatchObject({ code: 'unavailable' })
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 1]])
  })

  test('an Undo after a refresh listed the item as handled takes it out and puts the card back', async () => {
    let n = 0
    const { agent } = await loaded({
      ...reads(),
      'GET /api/today': () => ({ body: ++n === 1 ? today([card('a'), card('b')]) : today([card('b')], { [ID('a')]: rec('done', 1) }, [{ item: card('a'), aside: rec('done', 1) }]) }),
      [`PUT /api/today/${ID('a')}/aside`]: (req: { body?: string }) => ({ body: JSON.parse(req.body ?? '{}').reason === null ? rec(null, 2) : rec('done', 1) }),
    })
    await agent.setAside(ID('a'), 'done')
    await agent.refresh('problems')
    expect(handledOf(agent)).toEqual([[ID('a'), 'done', 1]])
    await agent.setAside(ID('a'), null)
    expect(ids(agent)).toEqual([ID('a'), ID('b')])
    expect(handledOf(agent)).toEqual([])
  })

  test("after a reload, Undo on a handled card brings it back at once (never a moment with neither), and a handled card's reason can change", async () => {
    let n = 0
    const { agent, calls } = await loaded({
      ...reads(),
      // The read after the Undo has the card back on Today, as the server keeps it.
      'GET /api/today': () => ({ body: ++n === 1
        ? today([], { [ID('a')]: rec('done', 1), [ID('b')]: rec('snoozed', 1) }, [{ item: card('a'), aside: rec('done', 1) }, { item: card('b'), aside: rec('snoozed', 1) }])
        : today([card('a')], { [ID('a')]: rec(null, 2), [ID('b')]: rec('snoozed', 1) }, [{ item: card('b'), aside: rec('snoozed', 1) }]) }),
      [`PUT /api/today/${ID('a')}/aside`]: { body: rec(null, 2) },
      [`PUT /api/today/${ID('b')}/aside`]: { body: rec('dismissed', 2) },
    })
    const back = agent.setAside(ID('a'), null)
    // At once, before the server answers: the card is on Today and out of the handled list.
    expect(ids(agent)).toEqual([ID('a')])
    expect(handledOf(agent)).toEqual([[ID('b'), 'snoozed', 1]])
    await back
    // A handled card set aside again with another reason: allowed, and its record follows.
    await agent.setAside(ID('b'), 'dismissed')
    expect(puts(calls, ID('b'))).toEqual([{ reason: 'dismissed', ifRev: 1 }])
    expect(handledOf(agent)).toEqual([[ID('b'), 'dismissed', 2]])
  })
})

// Route 179 and what Today reads of the fixes. Ways it could mislead: the card shows nothing until a reload; a teammate who
// was first is lost, or their record's private task is linked; a set-aside leaves the fix on screen; an older server, or a
// newer one's unknown state, fails all of Today.
describe('a fix from Today', () => {
  const TASK = 'c_AAAAAAAAAAAAAAAAAAAAAA'
  const today = (over: Record<string, unknown> = {}) => ({ items: [card('a'), card('b')], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null, ...over })
  const theirs = { state: 'working', by: 'm_priya', startedAt: iso(3000), taskId: null }
  /** Today as first read, then never again: what shows afterwards is the client's own doing. */
  const once = (body: unknown): Routes => { let n = 0; return { ...reads(), 'GET /api/today': () => (++n === 1 ? { body } : refusal(503, 'unavailable')) } }
  const fixes = (agent: HttpAgent) => agent.read().todayFixes

  test('starting sends the model and shows the fix as mine, working, before Today is read again', async () => {
    const { agent, calls } = await loaded({ ...once(today({ can: { [ID('a')]: { mode: 'agent', label: 'Fix it' } } })), [`POST /api/today/${ID('a')}/fix`]: { body: { taskId: TASK } } })
    expect(await agent.startFix(ID('a'), 'sonnet')).toEqual({ taskId: TASK })
    expect(calls.filter(c => c.method === 'POST' && c.path.endsWith('/fix')).map(c => JSON.parse(c.body ?? '{}'))).toEqual([{ model: 'sonnet' }])
    expect(fixes(agent).open[ID('a')]).toMatchObject({ state: 'working', by: agent.me()!.memberId, taskId: TASK })
  })
  test('a start before the schemas are here holds the tab from reloading', async () => {
    const s = server({ ...once(today()), [`POST /api/today/${ID('a')}/fix`]: { body: { taskId: TASK } } })
    const agent = new HttpAgent({ fetch: s.fetch })
    const started = agent.startFix(ID('a'), 'sonnet')
    expect(reloadHeld()).toBe(true)
    await started
    expect(reloadHeld()).toBe(false)
  })
  test("a teammate who was first: it rejects, and their fix is on the card with no task to open", async () => {
    const { agent } = await loaded({ ...once(today()), [`POST /api/today/${ID('a')}/fix`]: refusal(409, 'conflict', { current: theirs }) })
    await expect(agent.startFix(ID('a'), 'sonnet')).rejects.toMatchObject({ code: 'conflict' })
    expect(fixes(agent).open[ID('a')]).toMatchObject({ by: 'm_priya', taskId: null })
  })
  test('any other refusal rejects as it came and changes nothing', async () => {
    const { agent } = await loaded({ ...once(today()), [`POST /api/today/${ID('a')}/fix`]: refusal(403, 'forbidden', { reason: 'paused' }) })
    const before = fixes(agent)
    await expect(agent.startFix(ID('a'), 'sonnet')).rejects.toMatchObject({ code: 'forbidden', reason: 'paused' })
    expect(fixes(agent)).toBe(before)
  })
  test('setting the card aside ends its fix on screen, an Undo brings the card back with none, and a refusal puts the fix back', async () => {
    const body = today({ fixes: { [ID('a')]: { ...theirs, state: 'stopped' } } })
    const ok = await loaded({ ...once(body), [`PUT /api/today/${ID('a')}/aside`]: (r: { body?: string }) => ({ body: JSON.parse(r.body ?? '{}').reason === null ? rec(null, 2) : rec('done', 1) }) })
    await ok.agent.setAside(ID('a'), 'done')
    expect(fixes(ok.agent).open).toEqual({})
    await ok.agent.setAside(ID('a'), null)
    expect([ids(ok.agent), fixes(ok.agent).open]).toEqual([[ID('a'), ID('b')], {}])
    const no = await loaded({ ...once(body), [`PUT /api/today/${ID('a')}/aside`]: refusal(503, 'unavailable') })
    await expect(no.agent.setAside(ID('a'), 'done')).rejects.toMatchObject({ code: 'unavailable' })
    expect(fixes(no.agent).open[ID('a')]).toMatchObject({ state: 'stopped' })
  })
  test("an older server has none; a newer one's unknown entry is left out and the rest still reads", async () => {
    const old = await loaded(reads({ today: today() }))
    expect(fixes(old.agent)).toEqual({ open: {}, closed: [], can: {} })
    const later = await loaded(reads({ today: today({
      fixes: { [ID('a')]: { ...theirs, state: 'napping' }, [ID('b')]: { ...theirs, later: 1 } }, can: { [ID('a')]: { mode: 'magic', label: 'x' }, [ID('b')]: { mode: 'guide', label: 'Prepare it' } },
    }) }))
    expect(later.agent.read().resources.problems).toEqual({ status: 'ready' })
    expect([Object.keys(fixes(later.agent).open), fixes(later.agent).can]).toEqual([[ID('b')], { [ID('b')]: { mode: 'guide', label: 'Prepare it' } }])
  })
})

// Routes 191 to 193 and what a check left out. Ways it could mislead: an older tab fails all of Today over a kind it can't
// name; a rule it can't read hides the others; a refusal loses its reason; what the person said doesn't go with the dismissal.
describe("the store check's rules", () => {
  const RULE = { id: 'cr_AAAAAAAAAAAAAAAAAAAAAA', kind: 'late-orders', words: 'preorders', skus: [], by: 'm_priya', at: iso(1000) }
  const NEW = { kind: 'late-orders', words: 'preorders', skus: [] as string[] } satisfies AddCheckRule

  test('what was left out reads with an unknown kind dropped and an unknown severity said as urgent; none from an older server', async () => {
    const body = { items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null }
    const l = { rule: RULE.id, kind: 'late-orders', count: 2, sev: SEVERITIES[0] }
    const read = TodayAnswerReadSchema.parse({ ...body, leftOut: [l, { ...l, sev: 'later-severity' }, { ...l, kind: 'later-kind' }] })
    expect(read.leftOut).toEqual([l, { ...l, sev: SEVERITIES[1] }])
    expect(TodayAnswerReadSchema.parse(body).leftOut).toBeUndefined()
  })
  test('lists the rules it can read, adds one and removes one on an empty answer', async () => {
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/today/rules': { body: { rules: [RULE, { ...RULE, kind: 'later-kind' }] } },
      'POST /api/today/rules': { body: { rule: RULE, added: true } }, [`DELETE /api/today/rules/${RULE.id}`]: { status: 204, body: undefined },
    })
    expect(await agent.checkRules.list()).toEqual([RULE])
    expect(await agent.checkRules.add(NEW)).toEqual({ rule: RULE, added: true })
    await agent.checkRules.remove(RULE.id)
    expect(calls.filter(c => c.path.startsWith('/api/today/rules')).map(c => [c.method, c.body && JSON.parse(c.body)])).toEqual([['GET', undefined], ['POST', NEW], ['DELETE', undefined]])
  })
  test('a refusal rejects with its reason, for the card to say', async () => {
    const { agent } = await loaded({ ...reads(), 'POST /api/today/rules': refusal(400, 'invalid', { reason: 'check_rules_full' }) })
    await expect(agent.checkRules.add(NEW)).rejects.toMatchObject({ code: 'invalid', reason: 'check_rules_full' })
  })
  test('what the person said goes with the dismissal', async () => {
    const { agent, calls } = await loaded({ ...reads({ today: { items: [card('a')], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }), [`PUT /api/today/${ID('a')}/aside`]: { body: { ...rec('dismissed', 1), why: "They're preorders" } } })
    await agent.setAside(ID('a'), 'dismissed', false, "They're preorders")
    expect(puts(calls, ID('a'))).toEqual([{ reason: 'dismissed', why: "They're preorders", ifRev: 0 }])
  })
  test('the rule made with a dismissal goes with it, for its Undo to remove', async () => {
    const { agent, calls } = await loaded({ ...reads({ today: { items: [card('a')], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }), [`PUT /api/today/${ID('a')}/aside`]: { body: rec('dismissed', 1) } })
    await agent.setAside(ID('a'), 'dismissed', false, "They're preorders", RULE.id)
    expect(puts(calls, ID('a'))).toEqual([{ reason: 'dismissed', why: "They're preorders", rule: RULE.id, ifRev: 0 }])
  })
})
