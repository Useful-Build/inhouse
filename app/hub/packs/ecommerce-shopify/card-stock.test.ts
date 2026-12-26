// The names a stock card shows, read by the hub's own document over the read connection. Ways it can go wrong: a name
// the store didn't answer is guessed, another store is named, or the field check is widened for it.
import { describe, expect, it } from 'vitest'
import { signInClient, handDataset } from './test-kit'
import { readCardStock } from './card-stock'
import { CARD_STOCK_QUERY, documentHash } from './documents'
import { checkShopifyFields } from './scope/fields'
import type { Dataset } from '../../../test/upstreams/shopify/dataset'
import { createShopifyUpstream } from '../../../test/upstreams/shopify/server'

const product = (handDataset as Dataset).products[0]!
const variant = product.variants.nodes[0]!
const place = variant.inventoryItem.inventoryLevels.nodes[0]!.location.name!
const ITEM = `gid://shopify/InventoryItem/${variant.id.slice(variant.id.lastIndexOf('/') + 1)}`
const LOCATION = `gid://shopify/Location/${parseInt(documentHash(place), 16)}`
const read = (stock: { inventoryItemId?: string; locationId: string }, shop = 'example-fixture') =>
  signInClient(createShopifyUpstream(handDataset)).core.cardStock('shopify:store', shop, stock)

describe('cardStock', () => {
  it('names the item with its variant and SKU, and the location', async () => {
    expect(await read({ inventoryItemId: ITEM, locationId: LOCATION })).toEqual({
      ok: true,
      value: {
        item: { id: ITEM, product: product.title, variant: variant.title, sku: variant.sku },
        location: { id: LOCATION, name: place },
      },
    })
  })

  it('leaves out what has no node, and reads nothing for another store', async () => {
    expect(await read({ inventoryItemId: 'gid://shopify/InventoryItem/1', locationId: LOCATION })).toEqual({ ok: true, value: { location: { id: LOCATION, name: place } } })
    expect(await read({ locationId: LOCATION }, 'other-store')).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(readCardStock({ locationId: LOCATION }, { nodes: [] })).toBeNull()
  })

  it('a script can’t send the same read: the field check refuses it', () => {
    expect(checkShopifyFields(CARD_STOCK_QUERY, { ids: [ITEM] }).ok).toBe(false)
  })
})
