// What a person tells the agent about buying products, saved once per variant (`product_supply`), and the plan it reads
// back. A save is all or nothing: one thing wrong and nothing is written. Only products Inhouse has read stock for can be
// named (every variant that sold since the reads began), so a typo or another shop's SKU never becomes a row.
import { currencyDigits } from '../../shared/currency-digits.ts'
import type { Money } from '../../shared/contract/common.ts'
import type { StoredTodayItem } from '../../shared/contract/today.ts'
import type { SupplyFact } from '../../shared/reorder.ts'
import { recordActivity } from '../activity/store.ts'
import { LOW_STOCK, RED, heldToStockRules, lowStockCard } from './card.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { storedLeftOut } from '../today/view.ts'
import { rulesOf } from '../today/rules.ts'
import { brandZone } from '../today/result.ts'
import { newestStockRead } from './plan.ts'

/** The facts as a caller gives them: only the ones the person said. `clear` names saved ones to take back, so Shopify's word or "not known" stands again. */
export interface GivenFacts { clear?: readonly SupplyFact[] | undefined; supplier?: string | undefined; delivery_days?: number | undefined; min_order?: number | undefined; pack_size?: number | undefined; unit_cost?: { amount: string; currency: string } | undefined }
export interface GivenItem extends GivenFacts { sku?: string | undefined; variant_id?: string | undefined }
export type SupplyInput = { items: readonly GivenItem[] } | { supplier: string; facts: GivenFacts }

/** A saved value a save took the place of or cleared, with whose it was and when. */
export interface ReplacedFact { variantId: string; sku: string | null; title: string; fact: SupplyFact; was: unknown; by: string; atMs: number }

interface Known { variant_id: string; sku: string | null; title: string; currency: string; supplier: string | null }
const plain = (s: string) => s.trim().toLowerCase()

/** The variants a name can mean: read in Shopify and still there, each with the supplier it has now. */
const knownVariants = async (db: D1Database): Promise<Known[]> => (await db.prepare(
  `SELECT l.variant_id, l.sku, l.title, l.currency, COALESCE(json_extract(s.value_json, '$'), l.vendor) AS supplier
    FROM stock_levels l LEFT JOIN product_supply s ON s.variant_id = l.variant_id AND s.fact = 'supplier' WHERE l.gone = 0 ORDER BY l.variant_id`,
).all<Known>()).results

/** A price in the shop's currency as whole minor units, or what's wrong with it. String arithmetic: no float touches it. */
export function priceOf({ amount, currency }: { amount: string; currency: string }, shop: string): Money | { why: string } {
  if (currency !== shop) return { why: `the unit cost is in ${currency}, but the shop's currency is ${shop}` }
  const digits = currencyDigits(shop)
  const m = /^(\d{1,9})(?:\.(\d+))?$/.exec(amount)
  if (m === null || digits === undefined) return { why: `the unit cost "${amount}" isn't a plain amount such as 38.50` }
  const part = m[2] ?? ''
  if (part.length > digits) return { why: `the unit cost ${amount} has more decimals than ${shop} has` }
  const minor = Number(m[1]! + part.padEnd(digits, '0'))
  return minor > 0 ? { minor, currency } : { why: 'the unit cost must be more than 0' }
}

/** The variants each item names. `why`: the first name that means none, or more than one. */
function resolve(input: SupplyInput, known: readonly Known[]): { of: { v: Known; facts: GivenFacts }[] } | { why: string } {
  if ('supplier' in input) {
    const of = known.filter(v => v.supplier !== null && plain(v.supplier) === plain(input.supplier))
    return of.length === 0 ? { why: `No product has the supplier "${input.supplier}". supply_get shows each product's supplier.` } : { of: of.map(v => ({ v, facts: input.facts })) }
  }
  const byId = new Map(known.map(v => [v.variant_id, v]))
  const bySku = new Map<string, Known[]>()
  for (const v of known) if (v.sku !== null && v.sku.trim() !== '') bySku.set(plain(v.sku), [...bySku.get(plain(v.sku)) ?? [], v])
  const missing: string[] = []
  const of: { v: Known; facts: GivenFacts }[] = []
  const seen = new Set<string>()
  for (const { sku, variant_id, ...facts } of input.items) {
    const hits = variant_id !== undefined ? [byId.get(variant_id)].filter(v => v !== undefined) : bySku.get(plain(sku!)) ?? []
    const name = variant_id ?? sku!
    if (hits.length > 1) return { why: `More than one product has the SKU ${name}. Name each by its variant_id instead: ${hits.map(v => `${v.variant_id} (${v.title})`).join(', ')}.` }
    const v = hits[0]
    if (v === undefined) { missing.push(name); continue }
    if (seen.has(v.variant_id)) return { why: `${name} is in the list twice. Name each product once.` }
    seen.add(v.variant_id)
    of.push({ v, facts })
  }
  return missing.length === 0 ? { of } : { why: `Inhouse hasn't read these products: ${missing.join(', ')}. It knows a product once it has sold and a store check has read it. Leave them out, or check the SKU.` }
}

export async function saveSupply(db: D1Database, input: SupplyInput, by: { memberId: string; requestId: string; toolUseId?: string; nowMs: number }): Promise<{ saved: number; replaced: ReplacedFact[] } | { why: string }> {
  const r = resolve(input, await knownVariants(db))
  if ('why' in r) return r
  const rows: { v: string; f: SupplyFact; j: string }[] = []
  const cleared: { v: string; f: SupplyFact }[] = []
  for (const { v, facts } of r.of) {
    const { clear = [], unit_cost, supplier, ...counts } = facts
    const both = clear.find(f => facts[f] !== undefined)
    if (both !== undefined) return { why: `${v.title}: ${both} is both given and cleared.` }
    cleared.push(...clear.map(f => ({ v: v.variant_id, f })))
    const add = (f: SupplyFact, value: unknown) => { rows.push({ v: v.variant_id, f, j: JSON.stringify(value) }) }
    if (supplier !== undefined) add('supplier', supplier)
    for (const [f, n] of Object.entries(counts)) if (n !== undefined) add(f as SupplyFact, n)
    if (unit_cost !== undefined) {
      const price = priceOf(unit_cost, v.currency)
      if ('why' in price) return { why: `${v.title}: ${price.why}.` }
      add('unit_cost', price)
    }
  }
  const defaults: D1PreparedStatement[] = []
  if ('supplier' in input) {
    const name = plain(input.supplier)
    for (const fact of ['delivery_days', 'min_order', 'pack_size'] as const) {
      const value = input.facts[fact]
      if (value !== undefined) defaults.push(db.prepare(
        `INSERT INTO supplier_supply (supplier, fact, value_json, set_by, set_at_ms) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (supplier, fact) DO UPDATE SET value_json = excluded.value_json, set_by = excluded.set_by, set_at_ms = excluded.set_at_ms
          WHERE excluded.value_json <> supplier_supply.value_json`,
      ).bind(name, fact, JSON.stringify(value), by.memberId, by.nowMs))
      if (input.facts.clear?.includes(fact)) defaults.push(db.prepare('DELETE FROM supplier_supply WHERE supplier = ? AND fact = ?').bind(name, fact))
    }
  }
  const [before] = await db.batch<{ variant_id: string; fact: SupplyFact; value_json: string; set_by: string; set_at_ms: number }>([
    // Read in the write's own transaction: another person's save in between can't be replaced unseen.
    db.prepare(
      `SELECT p.variant_id, p.fact, p.value_json, p.set_by, p.set_at_ms FROM json_each(?) g
        JOIN product_supply p ON p.variant_id = json_extract(g.value, '$.v') AND p.fact = json_extract(g.value, '$.f') WHERE p.value_json IS NOT json_extract(g.value, '$.j')`,
    ).bind(JSON.stringify([...rows, ...cleared])),
    // A fact said again as it was keeps who said it first.
    db.prepare(
      `INSERT INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms)
        SELECT json_extract(value, '$.v'), json_extract(value, '$.f'), json_extract(value, '$.j'), ?, ? FROM json_each(?) WHERE true
        ON CONFLICT (variant_id, fact) DO UPDATE SET value_json = excluded.value_json, set_by = excluded.set_by, set_at_ms = excluded.set_at_ms WHERE excluded.value_json <> product_supply.value_json`,
    ).bind(by.memberId, by.nowMs, JSON.stringify(rows)),
    db.prepare("DELETE FROM product_supply WHERE (variant_id, fact) IN (SELECT json_extract(value, '$.v'), json_extract(value, '$.f') FROM json_each(?))").bind(JSON.stringify(cleared)),
    ...defaults,
    // By the call: one turn's saves share its request id, and each has its line.
    recordActivity(db, { template: 'supply_saved', fields: { items: r.of.length }, actorId: by.memberId, atMs: by.nowMs }, { source: 'supply', key: by.toolUseId ?? by.requestId }),
  ])
  await refreshCard(db, by.nowMs)
  const of = new Map(r.of.map(({ v }) => [v.variant_id, v]))
  return {
    saved: r.of.length,
    replaced: before!.results.map(p => {
      const { sku, title } = of.get(p.variant_id)!
      return { variantId: p.variant_id, sku, title, fact: p.fact, was: JSON.parse(p.value_json) as unknown, by: p.set_by, atMs: p.set_at_ms }
    }),
  }
}

/**
 * Today's low stock card, worked out again with what was just saved, so it doesn't go on saying a fact isn't known until
 * the next check. Only its words and sum change: when it was found and by which check stay, and while it's still urgent so
 * does that it moved up. One these facts make urgent keeps when, so a card set aside while it was calm comes back. Keep the original finding for Results and open fixes even if it no longer needs an order.
 */
async function refreshCard(db: D1Database, nowMs: number): Promise<void> {
  const read = await newestStockRead(db, await brandZone(db))
  if (read === null) return
  const row = await db.prepare(
    `SELECT s.slot_key, s.submit_json, s.left_out_json, i.id, i.item_json FROM routine_slots s
      LEFT JOIN today_items i ON i.slot_key = s.slot_key AND i.key = ? AND json_extract(i.item_json, '$.reorder.today') = ?
      WHERE s.routine_id = ? AND s.local_date = ? AND (i.id IS NOT NULL OR (s.state = 'ended' AND s.failure IS NULL))
      ORDER BY s.claimed_at_ms DESC LIMIT 1`,
  ).bind(LOW_STOCK, read.today, MORNING_CHECK_ROUTINE, read.today).first<{ slot_key: string; submit_json: string; left_out_json: string | null; id: string | null; item_json: string | null }>()
  if (!row) return
  const held = heldToStockRules(read, rulesOf(row.submit_json))
  const left = [...storedLeftOut(row.left_out_json).filter(l => l.kind !== LOW_STOCK), ...held.leftOut]
  const counts = db.prepare('UPDATE routine_slots SET left_out_json = ? WHERE slot_key = ? AND left_out_json IS ?')
    .bind(left.length ? JSON.stringify(left) : null, row.slot_key, row.left_out_json)
  if (row.item_json === null) {
    await counts.run()
    return
  }
  const card = lowStockCard(held.read)
  const { escalated, redAtMs, noOrder: _hidden, ...kept } = JSON.parse(row.item_json) as StoredTodayItem & { noOrder?: boolean }
  if (card === null) {
    await db.batch([counts, db.prepare("UPDATE today_items SET item_json = json_set(item_json, '$.noOrder', 1) WHERE id = ? AND item_json = ?").bind(row.id, row.item_json)])
    return
  }
  const lateIn = (r: StoredTodayItem['reorder']) => new Set(r?.lines.flatMap(l => (l.orderBy !== null && l.orderBy < r.today ? [l.variantId] : [])))
  const before = lateIn(kept.reorder)
  const joined = kept.sev === RED && card.sev === RED && [...lateIn(card.reorder)].some(id => !before.has(id))
  const red = card.sev !== RED ? {} : kept.sev === RED ? { ...(escalated && { escalated }), ...(joined ? { redAtMs: nowMs } : redAtMs !== undefined && { redAtMs }) } : { redAtMs: nowMs }
  const item = { ...kept, ...red, ...card }
  // A check that rewrote the card meanwhile read the same facts, so its words stand.
  await db.batch([counts, db.prepare('UPDATE today_items SET item_json = ? WHERE id = ? AND item_json = ?').bind(JSON.stringify(item), row.id, row.item_json)])
}
