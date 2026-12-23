// Today (P4 W3 routes 57 and 58, p4-w3.md section 5; acceptance 2 and S1's server side). Two groups:
//   1. the routes without a run: who may read and write, the body each write refuses, and an id that names nothing;
//   2. the morning check fills Today (needs the multi-config test build, `needsWatchBuild`): Run now on the system routine
//      reads the recorded store through the hub and returns the scripted `morning-check` scenario's one item, which the
//      server validates and saves; setting it aside, undoing it and a stale revision follow the brief's rules. Today build 2:
//      a second check the same day keeps one card per kind and a snooze, marks only a later find `newAt`, and `check`
//      names the shown run's end and the schedule's next time (the same as the Routines page's). Today build 2, PR 3: with
//      the test shop override set to the figures store (test/upstreams/shopify/datasets/figures/), the check's end reads the
//      figures and `summary` is the store's own sums; on the shop whose refunds read is refused, `refunds` is null and the
//      rest is there.
// Group 2 relies on the test build's scripted-model route (test/scripted-model/routes.ts): the system routine's prompt carries
// no `scenario:` marker, and the route plays `morning-check` for it; without the route the run ends `invalid_result` and the
// spec fails loud on the first check. The set-aside case reads the record's current revision first, so a D1 that earlier
// runs touched works too. The screens (Today, the problem panel) are the ship specs'. Expected answers are written here from
// the brief.
import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { actor, call, expectConflict, expectError, me } from './kit.ts'
import { auditWhere, readSql, writeSql } from './db.ts'
import { BRAND_TZ, alarmAndTick, alarmControl, needsLocalD1, needsWatchBuild, slotWhere } from './watch-kit.ts'
import { caseFor } from './cases.ts'
import { FIGURES_HOST, FIGURES_NO_REFUNDS_HOST, figuresDataset } from '../../test/upstreams/shopify/datasets/figures/dataset.ts'
import { TEST_SHOP_KEY, TEST_SHOP_OWNER } from '../../server/egress/test-shop.ts'

const dana = actor('memberA')
const leo = actor('memberB')
const admin = actor('admin')

/** A Today item id of the right shape (`p_` + 22) that names nothing. */
const NO_ITEM = 'p_e2eNobodyAAAAAAAAAAAAA'

test.describe('routes 57 and 58 without a run', () => {
  test.describe.configure({ mode: 'serial' })

  test('without a JWT, or with a garbage one, both routes are 401', async ({ request }) => {
    for (const key of [{ method: 'GET', pattern: '/api/today' }, { method: 'PUT', pattern: '/api/today/:id/aside' }]) {
      const c = caseFor(key)
      for (const token of [null, 'not-a-jwt']) expectError(await call(request, dana, key.method, c.path, { token, ...(c.json === undefined ? {} : { json: c.json }) }), 401, 'unauthorized')
    }
  })

  test('every Member and the Admin read the same Today, shaped { items, aside }; a query string is invalid', async ({ request }) => {
    const reads = []
    for (const who of [dana, leo, admin]) {
      const r = await call(request, who, 'GET', '/api/today')
      expect(r.status, r.text).toBe(200)
      expect(Array.isArray(r.json.items)).toBe(true)
      expect(r.json.aside && typeof r.json.aside === 'object' && !Array.isArray(r.json.aside)).toBe(true)
      reads.push(r.json)
    }
    expect(reads[1]).toEqual(reads[0])
    // From 12:40 UTC on a day with no check, Today holds a status card: a Member is told to ask Sam, Sam to do it.
    const own = (words: string) => words.replace(/^Ask Sam to ([a-z])/, (_, first: string) => first.toUpperCase())
    const items = reads[0].items.map((i: { next: string; draft: { title: string } }) => ({ ...i, next: own(i.next), draft: { ...i.draft, title: own(i.draft.title) } }))
    expect(reads[2]).toEqual({ ...reads[0], items })
    const bad = await call(request, dana, 'GET', '/api/today?x=1')
    expect(bad.status).toBe(400)
    expect(bad.json.error.code).toBe('invalid')
  })

  test('Today build 2: `check.nextAt` is the store check\'s next run as Routines shows it, and `newAt` is an object of instants', async ({ request }) => {
    const today = await call(request, dana, 'GET', '/api/today')
    expect(today.status, today.text).toBe(200)
    const routines = await call(request, dana, 'GET', '/api/routines')
    const def = (routines.json.routines as { id: string; next: { ms: number } }[]).find(r => r.id === 'routine-morning-check')
    expect(def, 'the store check is listed').toBeDefined()
    expect(today.json.check.nextAt).toEqual(def!.next)
    expect(today.json.check.nextAt.ms).toBeGreaterThan(Date.now() - 60_000)
    expect(today.json.newAt && typeof today.json.newAt === 'object' && !Array.isArray(today.json.newAt)).toBe(true)
  })

  test('Today build 2: 0900 moved the seeded check to the Store check, daily 06:00 and weekdays also 13:00 and 18:00', () => {
    needsLocalD1()
    expect(readSql("SELECT name, hour, minute, more_times, more_days_mask, catch_up_within_min, rev FROM routines WHERE id = 'routine-morning-check'")).toEqual([
      { name: 'Store check', hour: 7, minute: 30, more_times: '11:30,14:00,18:00', more_days_mask: 31, catch_up_within_min: 120, rev: 1 },
    ])
  })

  test('setting aside: an id that names nothing is 404 for every role that may write; a body that is not exactly { reason, ifRev } is 400; `declined` is not Today\'s', async ({ request }) => {
    for (const who of [dana, leo, admin]) expectError(await call(request, who, 'PUT', `/api/today/${NO_ITEM}/aside`, { json: { reason: 'snoozed', ifRev: 0 } }), 404, 'not_found')
    expectError(await call(request, dana, 'PUT', '/api/today/not-an-id/aside', { json: { reason: 'snoozed', ifRev: 0 } }), 404, 'not_found')
    for (const json of [{}, { reason: 'snoozed' }, { ifRev: 0 }, { reason: 'declined', ifRev: 0 }, { reason: 'later', ifRev: 0 }, { reason: 'snoozed', ifRev: -1 }, { reason: 'snoozed', ifRev: 0, extra: 1 }]) {
      const r = await call(request, dana, 'PUT', `/api/today/${NO_ITEM}/aside`, { json })
      expect(r.status, JSON.stringify(json)).toBe(400)
      expect(r.json.error.code).toBe('invalid')
    }
  })
})

test.describe('the morning check fills Today (S1, server side)', () => {
  needsWatchBuild()
  test.describe.configure({ mode: 'serial', timeout: 900_000 })
  interface Card { id: string; title: string }
  let card: Card
  let danaId: string

  test.beforeAll(async ({ request }) => {
    danaId = (await me(request, dana)).memberId as string
  })

  test('Run now on the morning check ends, and Today holds the scripted item with its sources, the same for every person', async ({ request }) => {
    const key = randomBytes(16).toString('hex')
    const run = await call(request, leo, 'POST', '/api/routines/routine-morning-check/run', { json: { clientKey: key } })
    expect(run.status, run.text).toBe(200)
    const slot = await slotWhere('routine-morning-check', 'the manual slot to end', s => s.slot_key === `now|routine-morning-check|${key}` && s.state === 'ended', 600_000)
    expect(slot.failure, 'the run ended clean: a result that did not validate would say invalid_result').toBeNull()
    for (const who of [dana, leo, admin]) {
      const r = await call(request, who, 'GET', '/api/today')
      expect(r.status, r.text).toBe(200)
      const found = (r.json.items as (Card & { sources?: { n: string }[] })[]).find(i => i.title === 'Orders waiting to ship')
      expect(found, 'the scripted item is on Today').toBeTruthy()
      expect(found!.sources?.map(s => s.n)).toContain('#1001')
      card = found!
    }
  })

  test('set aside: a snooze leaves Today for everyone, a stale revision is a 409 with the record as it is, an undo brings the card back, and each change is audited', async ({ request }) => {
    const before = auditWhere('today.set_aside').length
    // The record's revision as it is now (0: none yet), so the spec doesn't need a fresh D1.
    const rev0 = ((await call(request, dana, 'GET', '/api/today')).json.aside[card.id]?.rev as number | undefined) ?? 0
    const snooze = await call(request, dana, 'PUT', `/api/today/${card.id}/aside`, { json: { reason: 'snoozed', ifRev: rev0 } })
    expect(snooze.status, snooze.text).toBe(200)
    expect(snooze.json).toMatchObject({ reason: 'snoozed', rev: rev0 + 1, by: danaId })
    const seenByLeo = await call(request, leo, 'GET', '/api/today')
    expect((seenByLeo.json.items as Card[]).map(i => i.id)).not.toContain(card.id)
    expect(seenByLeo.json.aside[card.id]).toMatchObject({ reason: 'snoozed', rev: rev0 + 1 })

    const stale = expectConflict(await call(request, leo, 'PUT', `/api/today/${card.id}/aside`, { json: { reason: 'dismissed', ifRev: rev0 } }))
    expect(stale).toMatchObject({ reason: 'snoozed', rev: rev0 + 1 })

    const undo = await call(request, leo, 'PUT', `/api/today/${card.id}/aside`, { json: { reason: null, ifRev: rev0 + 1 } })
    expect(undo.status, undo.text).toBe(200)
    expect(undo.json).toMatchObject({ reason: null, rev: rev0 + 2 })
    expect(((await call(request, dana, 'GET', '/api/today')).json.items as Card[]).map(i => i.id)).toContain(card.id)
    const lines = auditWhere('today.set_aside').slice(before).map(l => JSON.parse(l.args_json) as { itemId: string; reason: string | null })
    expect(lines.map(l => [l.itemId, l.reason]), 'one line per accepted change, none for the conflict').toEqual([[card.id, 'snoozed'], [card.id, null]])
  })

  test('a second check the same day: one card per kind, a snooze holds through it, `newAt` only on a later find, `check` names the run', async ({ request }) => {
    const rev0 = ((await call(request, dana, 'GET', '/api/today')).json.aside[card.id]?.rev as number | undefined) ?? 0
    expect((await call(request, dana, 'PUT', `/api/today/${card.id}/aside`, { json: { reason: 'snoozed', ifRev: rev0 } })).status).toBe(200)
    const firstSlot = readSql<{ first_slot_key: string; created_at_ms: number }>('SELECT first_slot_key, created_at_ms FROM today_items WHERE id = ?', card.id)[0]!
    const key = randomBytes(16).toString('hex')
    expect((await call(request, leo, 'POST', '/api/routines/routine-morning-check/run', { json: { clientKey: key } })).status).toBe(200)
    const second = await slotWhere('routine-morning-check', 'the second manual slot to end', s => s.slot_key === `now|routine-morning-check|${key}` && s.state === 'ended', 600_000)
    expect(second.failure, 'the second run ended clean').toBeNull()

    const r = await call(request, admin, 'GET', '/api/today')
    expect(r.status, r.text).toBe(200)
    // The scripted item again: the same id, one row, still snoozed, first stored by the earlier run, not a later find.
    expect((r.json.items as Card[]).map(i => i.id)).not.toContain(card.id)
    expect(r.json.aside[card.id]).toMatchObject({ reason: 'snoozed', rev: rev0 + 1 })
    expect(readSql('SELECT first_slot_key, created_at_ms, slot_key FROM today_items WHERE id = ?', card.id)).toEqual([{ ...firstSlot, slot_key: second.slot_key }])
    expect(firstSlot.first_slot_key).not.toBe(second.slot_key)
    expect(r.json.newAt[card.id]).toBeUndefined()
    const ended = readSql<{ ended_at_ms: number }>('SELECT ended_at_ms FROM routine_slots WHERE slot_key = ?', second.slot_key)[0]!.ended_at_ms
    expect(r.json.check.lastAt).toEqual({ iso: new Date(ended).toISOString(), ms: ended })
    expect((await call(request, dana, 'PUT', `/api/today/${card.id}/aside`, { json: { reason: null, ifRev: rev0 + 1 } })).status).toBe(200)

    // A later find: a row the second run stored first (written here, as the scripted model always finds the same item).
    const laterId = 'p_e2eLaterFindAAAAAAAAAA'
    const createdAt = Date.now()
    const laterItem = {
      id: laterId, key: 'oversold', sev: '#b23c22', area: 'Stock', title: 'A variant is oversold', sub: 'One SKU below zero', cost: null, costNote: '', next: 'Check the SKU',
      found: [], sources: [], since: null, foundAt: { iso: new Date(createdAt).toISOString(), ms: createdAt }, routineRun: second.run_id,
    }
    const claimed = readSql<{ claimed_at_ms: number }>('SELECT claimed_at_ms FROM routine_slots WHERE slot_key = ?', second.slot_key)[0]!.claimed_at_ms
    writeSql(
      'INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms, first_slot_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      laterId, 'oversold', second.local_date, second.slot_key, claimed, second.run_id, JSON.stringify(laterItem), createdAt, second.slot_key,
    )
    try {
      const withLater = await call(request, dana, 'GET', '/api/today')
      expect(withLater.status, withLater.text).toBe(200)
      expect((withLater.json.items as Card[]).map(i => i.id)).toEqual(expect.arrayContaining([card.id, laterId]))
      expect(withLater.json.newAt).toEqual({ [laterId]: { iso: new Date(createdAt).toISOString(), ms: createdAt } })
    } finally {
      writeSql('DELETE FROM today_items WHERE id = ?', laterId)
    }
  })
})

test.describe('the store check reads the figures (Today build 2, PR 3)', () => {
  needsWatchBuild()
  test.describe.configure({ mode: 'serial', timeout: 900_000 })
  test.afterEach(() => { writeSql('DELETE FROM settings WHERE owner = ? AND key = ?', TEST_SHOP_OWNER, TEST_SHOP_KEY) })

  interface Money { minor: number; currency: string }
  interface Summary {
    tool: string; asOf: { iso: string; ms: number }
    sales: { total: Money; previous: Money | null } | null
    waiting: { count: number; oldestPaidAt: { iso: string; ms: number } | null } | null
    refunds: { total: Money; shareOfSales: number | null } | null
  }

  /** The store's sums for the week before `asOf`'s local date and the week before that, written here from the definitions. */
  function expected(asOfMs: number) {
    const store = figuresDataset(asOfMs)
    const dateIn = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: BRAND_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
    const today = dateIn(asOfMs)
    const back = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
    const last = new Set([1, 2, 3, 4, 5, 6, 7].map(back))
    const before = new Set([8, 9, 10, 11, 12, 13, 14].map(back))
    const cents = (amount: string) => Math.round(Number(amount) * 100)
    const live = store.orders.filter(o => o.test !== true && o.cancelledAt === null)
    const sales = (days: Set<string>) => live.filter(o => days.has(dateIn(Date.parse(o.processedAt)))).reduce((t, o) => t + cents(o.totalPriceSet!.shopMoney.amount), 0)
    const refunds = live.flatMap(o => o.refunds).filter(r => r.createdAt !== null && last.has(dateIn(Date.parse(r.createdAt)))).reduce((t, r) => t + cents(r.totalRefundedSet.shopMoney.amount), 0)
    const waiting = live.filter(o => ['PAID', 'PARTIALLY_REFUNDED'].includes(o.displayFinancialStatus ?? '') && o.displayFulfillmentStatus !== 'FULFILLED')
    const oldest = Math.min(...waiting.map(o => Date.parse(o.processedAt)))
    const usd = (minor: number) => ({ minor, currency: 'USD' })
    return {
      sales: { total: usd(sales(last)), previous: usd(sales(before)) },
      refunds: { total: usd(refunds), shareOfSales: refunds / sales(last) },
      waiting: { count: waiting.length, oldestPaidAt: { iso: new Date(oldest).toISOString(), ms: oldest } },
    }
  }

  /** Points the test build's reads at `host`, clears the stored figures, runs the check and waits for its summary. */
  async function checkOn(request: Parameters<typeof call>[0], host: string): Promise<Summary> {
    needsLocalD1()
    writeSql(
      `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES (?, ?, ?, 1, ?, 'e2e', 'e2e')
        ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json`, TEST_SHOP_OWNER, TEST_SHOP_KEY, JSON.stringify(host), Date.now(),
    )
    writeSql('DELETE FROM today_figure_days')
    writeSql('DELETE FROM today_summaries')
    const key = randomBytes(16).toString('hex')
    const run = await call(request, actor('memberB'), 'POST', '/api/routines/routine-morning-check/run', { json: { clientKey: key } })
    expect(run.status, run.text).toBe(200)
    const slot = await slotWhere('routine-morning-check', 'the check to end', s => s.slot_key === `now|routine-morning-check|${key}` && s.state === 'ended', 600_000)
    expect(slot.failure, 'Shopify is connected, so the figures task is scheduled').not.toBe('not_connected')
    let summary: Summary | null = null
    await expect.poll(async () => {
      // One scheduler pass, so the due figures task runs now rather than at the runtime's next alarm.
      expect((await alarmControl(request)).status).toBe(200)
      const r = await call(request, dana, 'GET', '/api/today')
      expect(r.status, r.text).toBe(200)
      summary = r.json.summary as Summary | null
      return summary !== null
    }, { timeout: 120_000, message: 'the figures task stored a summary' }).toBe(true)
    return summary!
  }

  test('the summary is the store\'s own sums: sales, the week before, refunds and their share, the waiting orders', async ({ request }) => {
    const s = await checkOn(request, FIGURES_HOST)
    const want = expected(s.asOf.ms)
    expect(s).toEqual({ tool: 'shopify', asOf: s.asOf, ...want })
    expect(want.sales.total.minor, 'the store had sales in the week').toBeGreaterThan(0)
    expect(want.refunds.total.minor, 'and refunds').toBeGreaterThan(0)
    // Every day of D-14..D-1 read in the brand's zone, none left unread.
    expect(readSql<{ n: number }>("SELECT COUNT(*) AS n FROM today_figure_days WHERE tz = ? AND sales_minor IS NOT NULL AND refunds_minor IS NOT NULL", BRAND_TZ)[0]!.n).toBe(14)
  })

  test('with refunds failing, `refunds` is null and sales and the waiting orders are still there', async ({ request }) => {
    const s = await checkOn(request, FIGURES_NO_REFUNDS_HOST)
    const want = expected(s.asOf.ms)
    expect(s.refunds).toBeNull()
    expect(s.sales).toEqual(want.sales)
    expect(s.waiting).toEqual(want.waiting)
    expect(readSql<{ n: number }>('SELECT COUNT(*) AS n FROM today_figure_days WHERE refunds_minor IS NOT NULL')[0]!.n, 'no refunds day stored as read').toBe(0)
  })
})

test.describe('the first check starts by itself once the store is connected', () => {
  needsWatchBuild()
  test.describe.configure({ mode: 'serial', timeout: 900_000 })
  const CHECK = 'routine-morning-check'

  test('with no good check yet, one scheduler pass signs the store in and starts it, once; Today shows it running, then its cards', async ({ request }) => {
    // A brand whose store was never checked: the seeded check and this run's earlier ones no longer count.
    writeSql("UPDATE routine_slots SET failure = 'run_failed' WHERE routine_id = ? AND state = 'ended' AND (failure IS NULL OR failure = 'incomplete')", CHECK)
    writeSql("DELETE FROM routine_slots WHERE routine_id = ? AND slot_key LIKE 'first|%'", CHECK)
    await alarmAndTick(request)
    const began = await slotWhere(CHECK, 'the first check to start', s => s.slot_key.startsWith('first|') && s.state !== 'claimed')
    const connected = readSql<{ connected_at_ms: number }>("SELECT connected_at_ms FROM connector_accounts WHERE account_id = 'shopify:store'")[0]!.connected_at_ms
    expect(began.slot_key, 'the claim names the connection').toBe(`first|${CHECK}|${connected}`)
    if (began.state === 'started') expect((await call(request, dana, 'GET', '/api/today')).json.progress).not.toBeNull()
    await alarmAndTick(request)
    const ended = await slotWhere(CHECK, 'the first check to end', s => s.slot_key === began.slot_key && s.state === 'ended', 600_000)
    expect(ended.failure).toBeNull()
    await alarmAndTick(request)
    expect(readSql<{ n: number }>("SELECT COUNT(*) AS n FROM routine_slots WHERE routine_id = ? AND slot_key LIKE 'first|%'", CHECK)[0]!.n).toBe(1)
    const today = await call(request, dana, 'GET', '/api/today')
    expect((today.json.items as { title: string }[]).map(i => i.title)).toContain('Orders waiting to ship')
  })
})
