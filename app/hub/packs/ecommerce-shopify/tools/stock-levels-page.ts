import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, LIMITS, STOCK_INCOMING, STOCK_LEVELS_PAGE, VARIANT_GID } from '../documents'
import { cap, capNullable, currencyExponent, enumValue, fail, instant, money, PrecisionError, runQuery, within, zHasNext, zId, zInt, zInventoryPolicy, type Cut, type Money } from '../shape'

const L = LIMITS.stock

const input = z.strictObject({
  ids: z.array(z.string().regex(VARIANT_GID)).min(1).max(L.variants).refine(ids => new Set(ids).size === ids.length, 'an id twice')
    .describe(`Variant ids, 1 to ${L.variants}. The fewer they are, the more locations of each are read, up to ${L.allLevels} for one alone.`),
})
type Input = z.infer<typeof input>

export const stockLevelsPageParser = z.object({
  shop: z.object({ name: z.string(), currencyCode: z.string() }),
  nodes: z.array(z.object({
    id: zId.regex(VARIANT_GID), sku: z.string().nullable(), title: z.string(), createdAt: z.string(), inventoryQuantity: zInt.nullable(), inventoryPolicy: zInventoryPolicy,
    product: z.object({ title: z.string(), vendor: z.string(), status: z.string() }),
    inventoryItem: z.object({
      tracked: z.boolean(),
      unitCost: z.object({ amount: z.string(), currencyCode: z.string() }).nullable(),
      inventoryLevels: z.object({ nodes: z.array(z.object({ quantities: z.array(z.object({ name: z.string(), quantity: zInt })).max(STOCK_INCOMING.length) })), pageInfo: zHasNext }),
    }),
  }).nullable()),
})
type Data = z.infer<typeof stockLevelsPageParser>

/** The locations read of each variant on a page of `n`. */
const levelsFor = (n: number): number => (n === 1 ? L.allLevels : L.fewer.findLast(f => n <= f.variants)?.levels ?? L.levels)
export const variablesFor = (i: Input): Record<string, unknown> => ({ ids: i.ids, levels: levelsFor(i.ids.length) })

/** A cost above zero in whole minor units; one Shopify holds in finer steps than the currency has isn't a known cost. */
function costOf(c: { amount: string; currencyCode: string } | null, currency: string): Money | null {
  if (c === null) return null
  if (c.currencyCode !== currency) fail('cost currency')
  try {
    const m = money(c.amount, c.currencyCode)
    return m.minor > 0 ? m : null
  } catch (e) {
    if (e instanceof PrecisionError) return null
    throw e
  }
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Each variant's stock across its locations. A vendor that is the shop's own name isn't a supplier: null. `gone`: a
 * deleted variant, or one of an archived product. `incoming` null: stocked at more locations than were read, so its sum
 * isn't known; ask for that variant with fewer others, or alone.
 */
export function mapStockLevels(d: Data, i: Input, levels: number) {
  const { currencyCode: currency, name: shop } = d.shop
  currencyExponent(currency)
  if (d.nodes.length !== i.ids.length) fail('nodes')
  const gone: string[] = []
  const items = d.nodes.flatMap((v, n) => {
    const id = i.ids[n]!
    if (v !== null && v.id !== id) fail('node order')
    if (v === null || enumValue(v.product.status) === 'ARCHIVED') {
      gone.push(id)
      return []
    }
    const cut: Cut = { truncated: false }
    const { tracked, unitCost, inventoryLevels: at } = v.inventoryItem
    const incoming = at.pageInfo.hasNextPage ? null : within(at.nodes, levels).reduce((sum, l) => {
      if (l.quantities.length !== 1 || l.quantities[0]!.name !== 'incoming') fail('quantity')
      return sum + l.quantities[0]!.quantity
    }, 0)
    if (tracked && v.inventoryQuantity === null) fail('stock')
    const vendor = v.product.vendor.trim()
    return [{
      id, sku: capNullable(cut, v.sku, CAPS.sku), product: cap(cut, v.product.title, CAPS.title), variant: cap(cut, v.title, CAPS.variantTitle), tracked,
      available: v.inventoryQuantity ?? 0, incoming, createdMs: instant(v.createdAt).ms, oversell: v.inventoryPolicy === 'CONTINUE', vendor: vendor === '' || same(vendor, shop) ? null : cap(cut, vendor, CAPS.vendor), unitCost: costOf(unitCost, currency),
    }]
  })
  return { currency, items, gone }
}

export const stockLevelsPage: ToolDef<Input> = {
  name: 'stock_levels_page',
  description:
    `Server only. Stock of up to ${L.variants} product variants by id: available and incoming units across their locations, whether stock is ` +
    'tracked, whether they sell at zero stock, when each was made, the SKU and titles, the vendor (null when it is the shop itself) and the unit cost in minor units, with the shop\'s currency. ' +
    `\`gone\` lists the ids that are deleted or archived. \`incoming\` is null for a variant at more locations than were read (${L.levels}; ` +
    `${L.fewer.map(f => `${f.levels} with at most ${f.variants} ids`).join('; ')}; ${L.allLevels} for one alone): ask for it with fewer others.`,
  mode: 'read',
  audience: 'server',
  input,
  run: (ctx, i) => {
    const v = variablesFor(i)
    return runQuery(ctx, STOCK_LEVELS_PAGE, v, stockLevelsPageParser, d => mapStockLevels(d, i, v.levels as number))
  },
}
