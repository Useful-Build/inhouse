// The names a stock card shows beside its ids: the item's product, variant and SKU and the location's name. A fixed read
// the hub writes itself, sent with the read connection (only it holds `read_locations`) and never through `query`, whose
// field allowlist is for documents a script wrote. Nothing here is a tool, so the agent reads none of it.
//
// Docs read 2026-12-26 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/queries/nodes (null for an id with no node)
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/InventoryItem (`variants`, `sku`; `read_inventory`, and `read_products` for the variants)
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/Location (`name`; `read_locations`)
import { z } from 'zod'
import { CARD_FACTS_CAPS, type CardStockFacts, type CardStockIds } from '../../index/contract'
import { CARD_STOCK_QUERY, SHOPIFY_API_VERSION } from './documents'
import { cap, type Cut } from './shape'

const stockIds = (s: CardStockIds): string[] => [...(s.inventoryItemId === undefined ? [] : [s.inventoryItemId]), s.locationId]

export const cardStockRead = (s: CardStockIds) => ({ document: CARD_STOCK_QUERY, variables: { ids: stockIds(s) }, apiVersion: SHOPIFY_API_VERSION })

const zItem = z.object({ id: z.string(), sku: z.string().nullable(), variants: z.object({ nodes: z.array(z.object({ title: z.string(), product: z.object({ title: z.string() }) })) }) })
const zLocation = z.object({ id: z.string(), name: z.string() })
const zNodes = z.object({ nodes: z.array(z.union([zItem, zLocation, z.object({}).strict(), z.null()])) })

const capped = (s: string, max: number) => cap({ truncated: false } satisfies Cut, s, max)

/** The names Shopify answered for the ids asked, each only when its own node was found; null when the answer doesn't read. */
export function readCardStock(s: CardStockIds, data: unknown): CardStockFacts | null {
  const parsed = zNodes.safeParse(data)
  if (!parsed.success || parsed.data.nodes.length !== stockIds(s).length) return null
  const found: CardStockFacts = {}
  for (const n of parsed.data.nodes) {
    if (n === null || !('id' in n)) continue
    if ('name' in n && n.id === s.locationId) found.location = { id: n.id, name: capped(n.name, CARD_FACTS_CAPS.location) }
    const v = 'variants' in n && n.id === s.inventoryItemId ? n.variants.nodes[0] : undefined
    if ('variants' in n && v !== undefined) {
      found.item = { id: n.id, product: capped(v.product.title, CARD_FACTS_CAPS.product), variant: capped(v.title, CARD_FACTS_CAPS.variant), sku: n.sku === null ? null : capped(n.sku, CARD_FACTS_CAPS.sku) }
    }
  }
  return found
}
