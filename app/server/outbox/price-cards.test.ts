// A card of price changes on real D1, from the call to the send. Ways it can go wrong, written first:
//  1. since each one always asks, a card over the bulk threshold stays one call, which the hub refuses once it's approved;
//  2. the card is stored with more rows than its reader takes, so nobody can open or answer it;
//  3. an Admin lowers the largest price drop while a card waits, or after its approval or during its send, and a deeper drop
//     still goes out; the card doesn't say why, or still offers Approve; a card within the new limit, or one with no drop, is stopped too;
//  4. an Admin lowers how many products one call may change, and a call already on a card is read product by product, so all of it passes.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { PRICE_DROP_SETTING } from '../../shared/contract/settings-table.ts'
import { ceiling } from '../permissions/test-support.ts'
import { itemHub, itemsOf, pass } from './batch/test-support.ts'
import { cardsOf } from './card.ts'
import { factsView } from './detail.ts'
import { outboxFacts } from './facts.ts'
import { cardWith, drain, FIX, fixWorld, port, rowsOf, stepHub } from './group/test-support.ts'
import { openOutbox } from './store.ts'
import { ASKER, fresh, HUB_FACTS, requestCtx, rowOf, sendNow } from './test-support.ts'
import type { OutboxActionRow } from './types.ts'
import { LAPSE_TEXT, LIMIT_RAISED_TEXT } from './words.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const ME = { memberId: ASKER, role: 'member' as const }
const PRICES = 'shopify.product.change_prices'

/** `n` products of `variants` variants each, every price going from 100.00 to `to`. */
const prices = (n: number, to = 8_000, variants = 1) => ({
  currency: 'USD',
  products: Array.from({ length: n }, (_, p) => ({
    productId: `gid://shopify/Product/${p + 1}`,
    variants: Array.from({ length: variants }, (_x, v) => ({ variantId: `gid://shopify/ProductVariant/${(p + 1) * 1_000 + v}`, price: { from: 10_000, to } })),
  })),
})
/** The outbox with a store that names every id a card asks for. */
const store = () => openOutbox({
  db, now: () => T0, requestId: fresh('req'), turnLive: async () => true, schedule: async () => {},
  facts: outboxFacts({
    db, hubAccounts: async () => HUB_FACTS,
    cardFacts: async ask => factsView({ orders: null, variants: ask.variantIds.map(id => ({ id, found: true as const, product: 'Linen shirt', sku: undefined })) }),
  }),
})
const request = (args: unknown) => store().request(requestCtx({ nowMs: T0 }), { operation: PRICES, args }, { mode: 'tool' })
async function waiting(args: unknown): Promise<OutboxActionRow> {
  const r = await request(args)
  if (r.outcome !== 'waiting') throw new Error(r.outcome === 'refused' ? `${r.reason}: ${r.text}` : r.outcome)
  return r.action
}
const card = async (id: string) => (await cardsOf(db, [(await rowOf(db, id))!], ME, T0))[0]!
const approve = async (id: string, n = 1) => {
  const row = (await rowOf(db, id))!
  return store().answer(ME, id, { choice: 'approve', ifRev: row.rev, ...(row.kind === 'batch' ? { upTo: n, totals: { records: n, units: n } } : {}) })
}
const limit = (percent: string) => db.prepare(
  `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_admin', 'req-drop')
   ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
).bind(PRICE_DROP_SETTING, JSON.stringify(percent)).run()

beforeEach(async () => {
  await fixWorld(db)
  await ceiling(db, PRICES, { enabled: true, perDayMax: 200, loweredRev: 1, unitsMax: 25, bulkThreshold: 5, batchMax: 500 })
  await db.batch([
    db.prepare("UPDATE connector_accounts SET currency = 'USD' WHERE account_id = 'shopify:store'"),
    db.prepare('DELETE FROM settings WHERE key = ?').bind(PRICE_DROP_SETTING),
  ])
})

describe('how many products one card takes (failure 1)', () => {
  it('25 products wait on one exact card, a product an item, and each goes out on its own once it is approved', async () => {
    const row = await waiting(prices(25))
    expect(row).toMatchObject({ kind: 'batch', verdict: 'exact', items_n: 25, records: 25 })
    expect((await card(row.id)).can).toMatchObject({ approve: true, alwaysAllow: false })
    expect(await approve(row.id, 25)).toMatchObject({ action: { state: 'approved' } })
    const hub = itemHub(db, () => 'ok')
    for (let at = T0 + 60_000; (await rowOf(db, row.id))!.state !== 'sent'; at += 1_000) await pass(db, row.id, { nowMs: at, hub: hub.gateway })
    expect(hub.calls.map(c => c.violation)).toEqual(Array(25).fill(null))
    expect(hub.calls.map(c => (c.req.args as { products: unknown[] }).products.length)).toEqual(Array(25).fill(1))
    expect(new Set((await itemsOf(db, row.id)).map(i => i.state))).toEqual(new Set(['sent']))
  })

  it('as many as one call to Shopify takes stay one card with one call; one more splits', async () => {
    expect(await waiting(prices(5))).toMatchObject({ kind: 'single', verdict: 'exact', guardrail: 'customer' })
    expect(await waiting(prices(6))).toMatchObject({ kind: 'batch', items_n: 6 })
  })

  it('splits the same as a step of a whole fix', async () => {
    const steps = await cardWith(db, () => T0, [{ operation: PRICES, args: prices(6) }, { operation: PRICES, args: prices(1, 7_000) }])
    const kinds = await db.prepare('SELECT kind, items_n FROM outbox_actions WHERE group_id = ? ORDER BY group_step').bind(steps.id).all()
    expect(kinds.results).toEqual([{ kind: 'batch', items_n: 6 }, { kind: 'single', items_n: 0 }])
  })
})

describe('how many rows one card holds (failure 2)', () => {
  it.each([
    ['5 products of 20 variants', prices(5, 8_000, 20)],
    ['one product of 100 variants', prices(1, 8_000, 100)],
  ])('refuses %s before anyone is asked, and says why', async (_, args) => {
    expect(await request(args)).toMatchObject({ outcome: 'refused', reason: 'invalid_args', text: expect.stringContaining('at most 100 products and variants in one call') })
  })

  it.each([
    ['one product of 99 variants', prices(1, 8_000, 99)],
    ['5 products of 19 variants', prices(5, 8_000, 19)],
  ])('a card of %s can be read and approved', async (_, args) => {
    const row = await waiting(args)
    expect((await card(row.id)).detail?.rows).toHaveLength(100)
    expect(await approve(row.id)).toMatchObject({ action: { state: 'approved' } })
  })
})

describe('the largest price drop, lowered since the card was made (failure 3)', () => {
  const NOW_25 = 'No price may drop by more than 25% now, and one here does, so it can’t be approved as it is.'

  it.each([['one call', 1], ['a card that splits', 6]])('%s can\'t be approved, and the card names the new limit; raised again, it can', async (_, n) => {
    const row = await waiting(prices(n, 6_999))
    expect(await card(row.id)).toMatchObject({ can: { approve: true, deny: true } })
    expect((await card(row.id)).lapsed).toBeUndefined()
    await limit('25%')
    expect(await approve(row.id, n)).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    expect((await rowOf(db, row.id))!.state).toBe('waiting')
    expect(await card(row.id)).toMatchObject({ lapsed: NOW_25, can: { approve: false, deny: true } })
    await limit('50%')
    expect((await card(row.id)).lapsed).toBeUndefined()
    expect((await card(row.id)).can.approve).toBe(true)
    expect(await approve(row.id, n)).toMatchObject({ action: { state: 'approved' } })
  })

  it('an approved call isn\'t sent: it waits again and names the new limit', async () => {
    const row = await waiting(prices(1, 6_999))
    await approve(row.id)
    await limit('25%')
    const { calls } = await sendNow(db, row.id, T0 + 60_000)
    expect(calls).toEqual([])
    expect(await rowOf(db, row.id)).toMatchObject({ state: 'waiting', lapsed_reason: 'over_limit' })
    expect(await card(row.id)).toMatchObject({ lapsed: NOW_25, can: { approve: false } })
    await limit('50%')
    expect(await card(row.id)).toMatchObject({ lapsed: LIMIT_RAISED_TEXT, can: { approve: true } })
    expect(await approve(row.id)).toMatchObject({ action: { state: 'approved' } })
  })

  it('a card that splits stops before its first product, or before the next one when it is lowered on the way', async () => {
    const before = await waiting(prices(6, 6_999))
    await approve(before.id, 6)
    await limit('25%')
    const none = itemHub(db, () => 'ok')
    await pass(db, before.id, { nowMs: T0 + 60_000, hub: none.gateway })
    expect(none.calls).toEqual([])
    await limit('50%')
    const during = await waiting(prices(6, 6_998))
    await approve(during.id, 6)
    const hub = itemHub(db, () => 'ok')
    const lowering = { runAction: async (req: Parameters<typeof hub.gateway.runAction>[0]) => { const r = await hub.gateway.runAction(req); await limit('25%'); return r } }
    await pass(db, during.id, { nowMs: T0 + 60_000, hub: lowering })
    expect(hub.calls).toHaveLength(1)
    const rest = await db.prepare("SELECT * FROM outbox_actions WHERE state = 'waiting' AND items_n = 5").first<OutboxActionRow>()
    expect(rest).toMatchObject({ lapsed_reason: 'over_limit' })
    expect((await card(rest!.id)).lapsed).toBe(NOW_25)
  })

  it('a whole fix with such a step can\'t be approved, and its card names the new limit', async () => {
    const steps = await cardWith(db, () => T0, [{ operation: PRICES, args: prices(1, 9_000) }, { operation: PRICES, args: prices(1, 6_999) }])
    await limit('25%')
    expect(await port(db, () => T0).answer(ME, steps.id, { choice: 'approve', ifRev: steps.rev, steps: 2 })).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    const shown = (await port(db, () => T0).list(ME, { state: 'waiting' } as never)).filter(r => r.chat_id === FIX)
    expect((await cardsOf(db, shown, ME, T0)).map(c => [c.lapsed, c.can.approve, c.can.deny])).toEqual([[NOW_25, false, true]])
  })

  it('leaves a drop within the new limit, a rise and a new compare-at price alone', async () => {
    const compareAt = { currency: 'USD', products: [{ productId: 'gid://shopify/Product/9', variants: [{ variantId: 'gid://shopify/ProductVariant/9', compareAt: { from: 9_000, to: 100 } }] }] }
    const rows = [await waiting(prices(1, 7_500)), await waiting(prices(1, 20_000)), await waiting(compareAt)]
    await limit('25%')
    for (const row of rows) {
      expect((await card(row.id)).lapsed).toBeUndefined()
      expect(await approve(row.id)).toMatchObject({ action: { state: 'approved' } })
      expect((await sendNow(db, row.id, T0 + 60_000)).calls).toHaveLength(1)
    }
  })
})

describe('the most products one call may change, lowered since the card was made (failure 4)', () => {
  const most = (unitsMax: number, loweredRev: number) => ceiling(db, PRICES, { enabled: true, perDayMax: 200, loweredRev, unitsMax, bulkThreshold: 5, batchMax: 500 })

  it('a waiting card of 10 can\'t be approved under a limit of 3, and can once the limit takes all 10 again', async () => {
    const row = await waiting(prices(10))
    expect((await card(row.id)).can.approve).toBe(true)
    await most(3, 2)
    expect(await card(row.id)).toMatchObject({ lapsed: LAPSE_TEXT.over_limit, can: { approve: false, deny: true } })
    expect(await approve(row.id, 10)).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    expect((await rowOf(db, row.id))!.state).toBe('waiting')
    await most(9, 3)
    expect((await card(row.id)).can.approve).toBe(false)
    await most(10, 3)
    expect((await card(row.id)).lapsed).toBeUndefined()
    expect(await approve(row.id, 10)).toMatchObject({ action: { state: 'approved' } })
  })

  it('an approved card of 10 isn\'t sent: it waits again, over the limit until the limit takes all 10', async () => {
    const row = await waiting(prices(10))
    await approve(row.id, 10)
    await most(3, 2)
    const hub = itemHub(db, () => 'ok')
    await pass(db, row.id, { nowMs: T0 + 60_000, hub: hub.gateway })
    expect(hub.calls).toEqual([])
    expect(await rowOf(db, row.id)).toMatchObject({ state: 'waiting', lapsed_reason: 'over_limit' })
    expect(await card(row.id)).toMatchObject({ lapsed: LAPSE_TEXT.over_limit, can: { approve: false } })
    await most(10, 3)
    expect(await card(row.id)).toMatchObject({ lapsed: LIMIT_RAISED_TEXT, can: { approve: true } })
  })

  it('the same for a step of a whole fix, waiting or approved', async () => {
    const steps = [{ operation: PRICES, args: prices(1, 9_000) }, { operation: PRICES, args: prices(10) }] as const
    const answer = (id: string, ifRev: number) => port(db, () => T0).answer(ME, id, { choice: 'approve', ifRev, steps: 2 })
    const shown = async (id: string) => {
      const row = (await port(db, () => T0).list(ME, {} as never)).find(r => r.id === id)!
      return { rev: row.rev, card: (await cardsOf(db, [row], ME, T0))[0]! }
    }
    const { id, rev } = await cardWith(db, () => T0, steps)
    await most(3, 2)
    expect((await shown(id)).card).toMatchObject({ lapsed: LAPSE_TEXT.over_limit, can: { approve: false, deny: true } })
    expect(await answer(id, rev)).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    await most(25, 3)
    expect(await answer(id, rev)).toMatchObject({ action: { state: 'approved' } })
    // Step 1 is one product, so it goes; the 10 behind it don't.
    await most(3, 4)
    const hub = stepHub(db, () => 'ok')
    await drain(db, id, hub.gateway, () => T0 + 60_000)
    expect(hub.calls.map(c => c.step)).toEqual([1])
    expect((await rowsOf(db, id)).map(r => [r.state, r.lapsed_reason])).toEqual([['sent', null], ['withdrawn', 'over_limit']])
  })
})
