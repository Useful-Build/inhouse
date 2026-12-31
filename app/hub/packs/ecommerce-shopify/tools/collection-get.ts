import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, COLLECTION_GET, LIMITS } from '../documents'
import { buildQuery } from '../search'
import { cap, enumValue, fail, nextCursor, runQuery, within, zCursor, zId, zPage, type Cut } from '../shape'
import { collectionOf, zCollection } from './collections-search'

const L = LIMITS.collectionGet
const COLLECTION_GID = /^gid:\/\/shopify\/Collection\/[1-9][0-9]{0,19}$/

const input = z.strictObject({
  collectionId: z.string().regex(COLLECTION_GID).describe('The collection\'s id, as collections_search returns it.'),
  after: zCursor.optional().describe('nextCursor from the previous call, for the collection\'s next products.'),
})
type Input = z.infer<typeof input>

const parser = z.object({
  collections: z.object({
    nodes: z.array(z.object({ ...zCollection, products: z.object({ nodes: z.array(z.object({ id: zId, title: z.string(), status: z.string() })), pageInfo: zPage }) })),
  }),
})

export const collectionGet: ToolDef<Input> = {
  name: 'collection_get',
  description:
    `Open one collection by its id: title, handle, productCount, automatic (true: rules, other collections or an app fill it, even in part, so products can't be added or removed from here) and its products, ` +
    `${L.products} at a time: id, title and status. Pass nextCursor as \`after\` for more. After a change to a collection that isn't clear, read it here to see ` +
    'which products are in it now. collection: null means no collection has that id.',
  mode: 'read',
  input,
  run: (ctx, i) => runQuery(
    ctx, COLLECTION_GET,
    { query: buildQuery([{ kind: 'eq', field: 'id', value: i.collectionId.slice(i.collectionId.lastIndexOf('/') + 1) }]), ...(i.after === undefined ? {} : { after: i.after }) },
    parser,
    d => {
      const c = within(d.collections.nodes, 1)[0]
      if (c === undefined) return { collection: null, nextCursor: null }
      // Shopify ignores a filter it can't apply and answers with every collection.
      if (c.id !== i.collectionId) fail('another collection')
      const cut: Cut = { truncated: false }
      const one = collectionOf(cut, c)
      const products = within(c.products.nodes, L.products).map(p => ({ id: p.id, title: cap(cut, p.title, CAPS.title), status: enumValue(p.status) }))
      return { collection: { ...one, products, truncated: cut.truncated }, nextCursor: nextCursor(c.products.pageInfo) }
    },
  ),
}

export const collectionGetParser = parser
