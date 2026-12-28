// The low stock card at a store check's end, and the facts behind it. Ways it can fail:
//  1. the merge of the two sources: Shopify's word beats a person's, or a fact neither gave gets a value (property);
//  2. the model's own low-stock card or `more` entry is kept, or the code's card isn't stored, comes out for a variant that
//     is sold out, oversold, untracked, gone or not due, or leads with the wrong one;
//  3. its colour or band: red only when stock runs out before a delivery ordered today could land;
//  4. reads that didn't finish clear the earlier card, stay unsaid, or ring an Admin; a paused store does the same;
//  5. a check past its cap loses a red card for it, or a brand with no store keeps the last store's stock;
//  6. a team's rule takes the whole card for one product, leaves one out without its count, or is undone by a saved fact.
import { fc, it as prop } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TodayItem } from '../../shared/contract/today.ts'
import { StoredTodayItemSchema } from '../../shared/contract/today.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { SUPPLY_FACTS } from '../../shared/reorder.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import type { EndSlot, ResultContext } from '../routines/results.ts'
import { morningCheck } from '../today/check.ts'
import { todayStore } from '../today/store.ts'
import { toProblem } from '../today/problem.ts'
import { activityReader } from '../activity/read.ts'
import { renderLine } from '../activity/render.ts'
import { SHOPIFY, addSlot, hubWith } from '../today/test-kit.ts'
import { besideLowStock } from './card.ts'
import { stockRead } from './plan.ts'
import { saveSupply } from './supply.ts'
import type { PinnedRule } from '../today/rules.ts'
import { readStock, variant } from './testing/support.ts'
import type { StockOf } from './testing/support.ts'

const db = env.DB
/** 7:30 AM in New York on Nov 16, 2026. */
const CLAIMED = Date.parse('2026-11-16T12:30:00Z')
const DAY = '2026-11-16'

const save = (v: string, fact: string, value: unknown) => db.prepare("INSERT OR REPLACE INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms) VALUES (?, ?, ?, 'm_system', 1)").bind(v, fact, JSON.stringify(value)).run()
const facts = async (id: number, f: { delivery_days?: number; min_order?: number; pack_size?: number; supplier?: string }) => { for (const [k, v] of Object.entries(f)) await save(variant(id), k, v) }
const FULL = { delivery_days: 14, min_order: 200, pack_size: 12, supplier: 'Kestrel Supply' }

const itemOf = (key: string, sev?: string) => {
  const kind = PROBLEM_KINDS[key as keyof typeof PROBLEM_KINDS]
  return { key, sev: sev ?? kind.sevs[0], area: kind.area, title: `${key} card`, sub: 's', number: null, cost: null, costNote: '', next: 'n', found: [], sources: [], since: null }
}
interface Ran { items: TodayItem[]; summary: string | null; failure?: string | undefined; noAlert?: true | undefined; leftOut?: unknown; slot: string }
/** Ends one check of the day with the model's `items`, applying its statements as the end does. */
async function check(claimed: number, o: { rules?: PinnedRule[]; ignored?: unknown[]; items?: unknown[]; more?: string[]; hub?: unknown; connections?: unknown; time?: string } = {}): Promise<Ran> {
  const { key, turnId, runId } = await addSlot({ claimed, localDate: DAY, time: o.time ?? '07:30' })
  if (o.rules) await db.prepare('UPDATE routine_slots SET submit_json = ? WHERE slot_key = ?').bind(JSON.stringify({ rules: o.rules }), key).run()
  const slot = { ...(await db.prepare('SELECT * FROM routine_slots WHERE slot_key = ?').bind(key).first<EndSlot>())!, rules: o.rules ?? [] }
  const out = await morningCheck(slot, { outcome: 'done', failure: null, structuredOutput: { coverage: 'complete', gaps: [], items: o.items ?? [], leads: [], more: o.more ?? [], ...(o.ignored ? { ignored: o.ignored } : {}) } } as unknown as Parameters<typeof morningCheck>[1], {
    db, hub: o.hub ?? SHOPIFY, connections: o.connections ?? { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }, nowMs: claimed + 60_000, runId, turnId, tasks: { busyChats: async () => [] },
  } as unknown as ResultContext)
  await db.batch([...out.statements, db.prepare("UPDATE routine_slots SET state = 'ended', failure = ?, result_text = ?, ended_at_ms = ? WHERE slot_key = ?").bind(out.failure ?? null, out.summary, claimed + 60_000, key)])
  const rows = (await db.prepare('SELECT item_json FROM today_items WHERE slot_key = ? ORDER BY rowid').bind(key).all<{ item_json: string }>()).results
  return { items: rows.map(r => JSON.parse(r.item_json) as TodayItem), summary: out.summary, failure: out.failure, noAlert: out.noAlert, leftOut: out.leftOut, slot: key }
}

beforeEach(async () => {
  await db.batch(['product_supply', 'stock_sales_days', 'stock_levels', 'today_items', 'today_picks', 'routine_slots', 'tool_calls'].map(t => db.prepare(`DELETE FROM ${t}`)))
})

describe('the two sources of a fact (failure 1)', () => {
  const said = fc.record({
    supplier: fc.option(fc.constantFrom('Kestrel Supply', 'Fieldhouse Goods')), delivery_days: fc.option(fc.integer({ min: 1, max: 90 })), min_order: fc.option(fc.integer({ min: 1, max: 500 })), pack_size: fc.option(fc.integer({ min: 1, max: 48 })),
    unit_cost: fc.option(fc.integer({ min: 1, max: 9999 }).map(minor => ({ minor, currency: 'USD' }))),
  })
  prop.prop([said, fc.option(fc.constantFrom('Vendor Co', 'Kestrel Supply')), fc.option(fc.integer({ min: 1, max: 9999 }))], { numRuns: runs('default') })("a person's word first, then Shopify's, and nothing in place of neither", async (person, vendor, cost) => {
    await db.prepare('DELETE FROM product_supply').run()
    await readStock(CLAIMED, [{ id: 1, sold: 14, available: 5, vendor, cost }])
    for (const [f, v] of Object.entries(person)) if (v !== null) await save(variant(1), f, v)
    const { supply, saved } = (await stockRead(db, 'America/New_York', DAY, CLAIMED))!.variants[0]!
    expect(supply).toEqual({
      supplier: person.supplier === null ? vendor : person.supplier, deliveryDays: person.delivery_days, minOrder: person.min_order, packSize: person.pack_size,
      unitCost: person.unit_cost === null ? (cost === null ? null : { minor: cost, currency: 'USD' }) : person.unit_cost,
    })
    expect(Object.keys(saved).sort()).toEqual(SUPPLY_FACTS.filter(f => person[f] !== null).sort())
  })
})

describe('the card (failures 2 and 3)', () => {
  const lead: StockOf = { id: 1, title: 'Ridge 30L Pack', sold: 294, available: 190, incoming: 108, cost: 3850 }
  it("comes from the stored reads, never the model's own, and Today serves its sum", async () => {
    await readStock(CLAIMED, [
      lead, { id: 2, sold: 14, available: 0 }, { id: 3, sold: 14, available: -4 }, { id: 4, sold: 14, available: 1, tracked: false }, { id: 5, sold: 14, available: 1, gone: true }, { id: 6, sold: 14, available: 8 }, { id: 7, title: 'Canvas Day Pack', sold: 42, available: 12 },
    ])
    await facts(1, FULL)
    const ran = await check(CLAIMED, { items: [itemOf('open-returns'), itemOf('low-stock')], more: [] })
    expect(ran.items.map(i => [i.key, i.title, i.sev])).toEqual([['open-returns', 'open-returns card', '#b97a14'], ['low-stock', 'Ridge 30L Pack runs out Nov 30', '#b97a14']])
    expect(ran).toMatchObject({ summary: 'found 2 things', failure: undefined })
    const p = toProblem(StoredTodayItemSchema.parse(ran.items[1]), 'USD', CLAIMED, CLAIMED, DAY)
    expect(p).toMatchObject({ band: 'today', headline: { figure: '14', words: 'days of stock left' }, facts: [{ label: 'Order by', value: 'Today, Nov 16', tone: 'bad' }, { label: 'Order', value: '636 units' }, { label: 'Cost', value: '$24,486' }] })
    expect(p.reorder).toMatchObject({ today: DAY, readAt: { ms: CLAIMED }, total: 2, lines: [{ variantId: variant(1), quantity: 636 }, { variantId: variant(7), quantity: null, missing: ['supplier', 'delivery_days', 'min_order', 'pack_size', 'unit_cost'] }] })
    // Read the next day, before that day's check: the day has passed, and the sum is still the one that was made.
    const late = toProblem(StoredTodayItemSchema.parse(ran.items[1]), 'USD', CLAIMED, CLAIMED + 86_400_000, '2026-11-17')
    expect(late).toMatchObject({ headline: { figure: '13' }, facts: [{ label: 'Order by', value: 'Nov 16, passed', tone: 'bad' }, {}, {}], reorder: p.reorder })
    expect(late.found[0]).toEqual(['Order by', 'Nov 16, passed'])
  })
  it('is red once stock runs out before a delivery could land, and there is none when nothing is due', async () => {
    await readStock(CLAIMED, [lead])
    await facts(1, { ...FULL, delivery_days: 15 })
    expect(await check(CLAIMED, { more: ['low-stock'] })).toMatchObject({ items: [{ key: 'low-stock', sev: '#b23c22' }], summary: 'found 1 thing' })
    await facts(1, { ...FULL, delivery_days: 13 })
    await readStock(CLAIMED + 1000, [lead])
    expect(await check(CLAIMED + 1000, { time: '11:30', items: [itemOf('low-stock')] })).toMatchObject({ items: [], summary: 'found 0 things' })
  })
  it("a dismissed card's line names its kind, never the new title a saved fact rewrites", async () => {
    const stock = (at = CLAIMED) => readStock(at, [
      { id: 1, sku: 'HX-01', title: 'Hex Mug', sold: 294, available: 100 },
      { id: 2, sku: 'HX-02', title: 'Hex Cup', sold: 294, available: 120 },
    ])
    await stock()
    for (const id of [1, 2]) await facts(id, FULL)
    const ran = await check(CLAIMED)
    const id = ran.items[0]!.id
    const dismissedTitle = ran.items[0]!.title
    expect(dismissedTitle).toContain('Hex Mug runs out')
    const aside = await todayStore({ db }).setAside({ id, reason: 'dismissed', ifRev: 0 }, { actorId: 'm_system', requestId: 'req_dismiss_supply', nowMs: CLAIMED + 70_000 })
    expect(aside).toMatchObject({ ok: { reason: 'dismissed' } })
    try {
      await saveSupply(db, { items: [{ sku: 'HX-02', delivery_days: 45 }] }, { memberId: 'm_system', nowMs: CLAIMED + 80_000, requestId: 'req_supply_rewrite' })
      const now = JSON.parse((await db.prepare('SELECT item_json FROM today_items WHERE id = ?').bind(id).first<string>('item_json'))!) as TodayItem
      expect(now.title).toContain('Hex Cup runs out')
      expect(now.title).not.toBe(dismissedTitle)
      const page = await activityReader({ db }).page({ limit: 50, before: null })
      const row = page.rows.find(r => r.template === 'today_dismissed' && r.fields_json === JSON.stringify({ item: id }))!
      const line = renderLine(row, page.names, page.items)
      expect(line.text).toBe('Inhouse system dismissed the low stock card on Today')
      expect(line.text).not.toContain(now.title)
    } finally {
      await db.batch([
        db.prepare('DELETE FROM today_aside WHERE item_id = ?').bind(id),
        db.prepare("DELETE FROM activity_lines WHERE source = 'today-aside' AND source_key = ?").bind(`${id}|1`),
        db.prepare("DELETE FROM activity_lines WHERE source = 'supply' AND source_key = 'req_supply_rewrite'"),
      ])
    }
  })

  it('a full list gives up its last amber card for it, never a red one while there is an amber', () => {
    const cards = ['red', 'amber', 'amber', 'red'].map((c, i) => ({ key: `k${i}`, sev: c === 'red' ? '#b23c22' : '#b97a14' }))
    const keys = (max: number, of = cards) => { const r = besideLowStock(of, max); return [r.cards.map(c => c.key).join(' '), r.over?.key ?? null] }
    expect([keys(5), keys(4), keys(2, [cards[0]!, cards[3]!])]).toEqual([['k0 k1 k2 k3', null], ['k0 k1 k3', 'k2'], ['k0', 'k3']])
  })
})

describe("the team's rules (failure 6)", () => {
  const RED = '#b23c22', AMBER = '#b97a14'
  const rule = (n: number, skus: string[], kind = 'low-stock'): PinnedRule => ({ id: `cr_${String(n).padStart(22, '0')}`, kind: kind as PinnedRule['kind'], words: "products we won't reorder", skus })
  /** Two late, one due in time, one due with no SKU, one not due. */
  const stock = (at = CLAIMED) => readStock(at, [
    { id: 1, sku: 'HX-01', title: 'Hex Mug', sold: 294, available: 100 }, { id: 2, sku: 'HX-02', title: 'Hex Cup', sold: 294, available: 120 }, { id: 3, sku: 'RIDGE', title: 'Ridge 30L Pack', sold: 294, available: 300 },
    { id: 4, sku: null, title: 'HX-01', sold: 14, available: 5 }, { id: 5, sku: 'CAP', title: 'Trail Cap', sold: 14, available: 900 },
  ])
  const lines = (r: Ran) => r.items.flatMap(i => i.reorder?.lines.map(l => l.title) ?? [])
  beforeEach(async () => { await stock(); for (const id of [1, 2, 3, 5]) await facts(id, FULL) })

  it('take out only the products to order that they name, a count and a severity each, and the rest makes the card', async () => {
    expect(await check(CLAIMED)).toMatchObject({ items: [{ title: 'Hex Mug runs out Nov 20', sev: RED }], leftOut: undefined })
    await stock(CLAIMED + 1000)
    // The second rule names one the first took, one due in time and one that isn't due.
    const ran = await check(CLAIMED + 1000, { time: '08:30', rules: [rule(1, ['HX-01', 'HX-02']), rule(2, ['HX-02', 'RIDGE', 'CAP']), rule(3, ['RIDGE'], 'oversold')] })
    expect([lines(ran), ran.items[0]!.sev]).toEqual([['HX-01'], AMBER])
    expect(ran.leftOut).toEqual([{ rule: rule(1, []).id, kind: 'low-stock', count: 2, sev: RED }, { rule: rule(2, []).id, kind: 'low-stock', count: 1, sev: AMBER }])
  })
  it('no card is left when they name every one, and a word of the model about it is dropped', async () => {
    await db.prepare('DELETE FROM stock_levels WHERE variant_id = ?').bind(variant(4)).run()
    await db.prepare("UPDATE stock_sales_days SET units_json = json_remove(units_json, '$.\"' || ? || '\"')").bind(variant(4)).run()
    const ran = await check(CLAIMED, { rules: [rule(1, ['HX-01', 'HX-02', 'RIDGE'])], ignored: [{ rule: 7, kind: 'low-stock', count: 9, sev: AMBER }] })
    expect(ran).toMatchObject({ items: [], failure: undefined, leftOut: [{ rule: rule(1, []).id, kind: 'low-stock', count: 3, sev: RED }] })
  })
  it('refreshes rule counts and retires a card when only the excluded product is late', async () => {
    await readStock(CLAIMED, [{ id: 1, sku: 'HX-01', sold: 14, available: 10 }, { id: 2, sku: 'HX-02', sold: 14, available: 20 }])
    await check(CLAIMED, { rules: [rule(1, ['HX-02'])] })
    const today = () => todayStore({ db }).read(CLAIMED + 90_000)
    expect((await today()).items).toHaveLength(1)
    await saveSupply(db, { items: [{ sku: 'HX-01', delivery_days: 5 }, { sku: 'HX-02', delivery_days: 45 }] }, { memberId: 'm_system', nowMs: CLAIMED + 80_000, requestId: 'req_refresh' })
    expect(await today()).toMatchObject({ items: [], leftOut: [{ rule: rule(1, []).id, kind: 'low-stock', count: 1, sev: RED }] })
  })

  it('hold when a saved fact works the card out again, and a rule made from it names no product without a SKU', async () => {
    const ran = await check(CLAIMED, { rules: [rule(1, ['HX-01'])] })
    expect(lines(ran)).toEqual(['Hex Cup', 'Ridge 30L Pack', 'HX-01'])
    expect(toProblem(StoredTodayItemSchema.parse(ran.items[0]), 'USD', CLAIMED, CLAIMED, DAY).leaveOut).toEqual({ kind: 'low-stock', skus: ['HX-02', 'RIDGE'] })
    await saveSupply(db, { items: [{ sku: 'HX-02', min_order: 600 }] }, { memberId: 'm_system', nowMs: CLAIMED, requestId: 'req_rules_refresh' })
    const now = JSON.parse((await db.prepare('SELECT item_json FROM today_items').first<string>('item_json'))!) as TodayItem
    expect(now.reorder!.lines.map(l => [l.title, l.minOrder])).toEqual([['Hex Cup', 600], ['Ridge 30L Pack', 200], ['HX-01', null]])
  })
})

describe('reads that did not finish (failure 4)', () => {
  it('keep the earlier card, name stock levels, and post no alert', async () => {
    await readStock(CLAIMED, [{ id: 1, title: 'Ridge 30L Pack', sold: 294, available: 190 }])
    await facts(1, FULL)
    const first = await check(CLAIMED)
    expect(first.items).toHaveLength(1)
    // The next check's own levels never arrived.
    const later = await check(CLAIMED + 3_600_000, { time: '11:30', items: [itemOf('low-stock')] })
    expect(later).toMatchObject({ failure: 'incomplete', noAlert: true, items: [{ id: first.items[0]!.id, title: 'Ridge 30L Pack runs out Nov 25' }] })
    expect(later.summary).toContain('stock levels')
  })
  it('a paused store keeps it too', async () => {
    await readStock(CLAIMED, [{ id: 1, sold: 294, available: 190 }])
    await facts(1, FULL)
    await check(CLAIMED)
    const paused = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [{ connector: 'shopify', configured: true, status: { paused: true } }] }) }
    expect((await check(CLAIMED + 3_600_000, { time: '11:30', hub: hubWith([]), connections: paused })).items.map(i => i.key)).toEqual(['low-stock'])
  })
  it("a brand with no store any more loses the store's sales and stock, never what a person said (failure 5)", async () => {
    await readStock(CLAIMED, [{ id: 1, sold: 294, available: 190 }])
    await facts(1, FULL)
    await check(CLAIMED, { hub: hubWith([]) })
    const count = async (t: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n
    expect([await count('stock_sales_days'), await count('stock_levels'), await count('product_supply')]).toEqual([0, 0, 4])
  })
})
