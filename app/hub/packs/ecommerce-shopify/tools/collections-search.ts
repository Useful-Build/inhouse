import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { handPicked, zSources, type Sources } from '../collection-sources'
import { CAPS, COLLECTIONS_SEARCH, LIMITS } from '../documents'
import { pageVariables } from '../search'
import { cap, nextCursor, runQuery, within, zCount, zCursor, zId, zPage, type Cut } from '../shape'
import { TEXT } from './products-search'

const L = LIMITS.collectionsSearch

const input = z.strictObject({
  text: z.string().regex(TEXT).optional().describe('Words in the collection\'s title. Leave it out to list them all.'),
  first: z.number().int().min(1).max(L.maxFirst).optional().describe(`Collections per page, 1 to ${L.maxFirst} (default ${L.defaultFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same text.'),
})
type Input = z.infer<typeof input>

/** What both collection reads ask of a collection. */
export const zCollection = {
  id: zId,
  title: z.string(),
  handle: z.string(),
  productsCount: z.object({ count: zCount }).nullable(),
  sources: zSources,
}
const parser = z.object({ collections: z.object({ nodes: z.array(z.object(zCollection)), pageInfo: zPage }) })

export function collectionOf(cut: Cut, c: { id: string; title: string; handle: string; productsCount: { count: number } | null; sources: Sources }) {
  return {
    id: c.id,
    title: cap(cut, c.title, CAPS.title),
    handle: cap(cut, c.handle, CAPS.handle),
    productCount: c.productsCount === null ? null : c.productsCount.count,
    automatic: handPicked(c.sources) === null,
  }
}

export const collectionsSearch: ToolDef<Input> = {
  name: 'collections_search',
  description:
    `Find collections by words in their title, or list them all by title. Returns at most \`first\` (1 to ${L.maxFirst}, default ${L.defaultFirst}): id, title, handle, ` +
    'productCount and automatic (true: rules, other collections or an app fill it, even in part, so products can\'t be added or removed from here). Pass nextCursor as `after` for more. For the ' +
    'products in one, use collection_get with its id.',
  mode: 'read',
  input,
  run: (ctx, i) => {
    const variables = pageVariables(i, L.defaultFirst, i.text === undefined ? [] : [{ kind: 'phrase', value: i.text }])
    return runQuery(ctx, COLLECTIONS_SEARCH, variables, parser, d => ({
      items: within(d.collections.nodes, variables.first as number).map(c => {
        const cut: Cut = { truncated: false }
        const one = collectionOf(cut, c)
        return { ...one, truncated: cut.truncated }
      }),
      nextCursor: nextCursor(d.collections.pageInfo),
    }))
  },
}

export const collectionsSearchParser = parser
