// How a collection is filled. Shopify builds each one from sources: products picked by hand, rules, other collections, or a
// source an app shares, and one source can mix them and leave products out. Only one kind is safe to add to or take from
// here: a single source of the collection's own that holds nothing but products picked by hand. In any other, a rule, an
// exclusion or another collection has its own say about what's in it, so the reads call it `automatic` and the writes
// refuse it.
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10): https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Collection
// (`sources`; `ruleSet` is deprecated for it), .../objects/CollectionConditionsSource and
// https://shopify.dev/docs/apps/build/product-merchandising/products-and-collections/migrate-to-flexible-collections
import { z } from 'zod'

const ids = z.array(z.object({ id: z.string() }))
/** A source of another kind answers its id alone. */
export const zSources = z.array(z.object({
  id: z.string().regex(/^gid:\/\/shopify\/[A-Za-z]{1,60}\/[A-Za-z0-9-]{1,64}$/),
  shareable: z.boolean().optional(),
  targetType: z.string().optional(),
  inclusion: z.object({ conditions: ids }).optional(),
  exclusion: z.object({ conditions: ids, selections: z.object({ nodes: z.array(z.object({ product: z.object({ id: z.string() }) })) }) }).nullable().optional(),
}))
export type Sources = z.infer<typeof zSources>

/** The one source products are picked into by hand, or null when anything else fills the collection too. */
export function handPicked(sources: Sources): string | null {
  const [one, ...rest] = sources
  if (one === undefined || rest.length > 0 || one.shareable !== false || one.targetType !== 'PRODUCTS' || one.inclusion === undefined) return null
  const leavesOut = one.exclusion && (one.exclusion.conditions.length > 0 || one.exclusion.selections.nodes.length > 0)
  return one.inclusion.conditions.length > 0 || leavesOut ? null : one.id
}
