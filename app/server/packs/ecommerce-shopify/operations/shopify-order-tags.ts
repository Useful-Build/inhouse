// What `shopify.order.tag_add` and `shopify.order.tag_remove` share (Stage 1 M3-S1, N21): 1 to 100 distinct orders and
// 1 to 5 distinct clean tags, scope `{ shop, tags }` (Stage 2 A4: `tags` is the digest of the exact tag set, so an
// "Always allow" covers that set only), one record and one unit per order. A call over the bulk threshold, or a
// multi-order call under a grant, splits into one item per order (`items`); a call collected into a batch stays one
// item, so its line names every order in it (at most the bulk threshold, 5). The hub checks the arguments again,
// strictly, and takes at most 5 orders in one call (hub/packs/ecommerce-shopify/write/ops/tags.ts).
import { z } from 'zod'
import type { ActionDetail } from '../../../../shared/contract/actions.ts'
import { andList, countOf } from '../../../outbox/operations/count-words.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { detailOf, orderRow } from '../../../outbox/detail.ts'
import type { CardFactsView, FactsWanted } from '../../../outbox/detail.ts'
import type { AlwaysWords } from '../../../outbox/operations/types.ts'

/** A Shopify order's GraphQL id, the form the read tools return. */
const ORDER_ID = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/
/** The most orders one call may name (N21); past the ceiling's bulk threshold it's one exact batch card. */
export const ORDERS_MAX = 100
/**
 * One tag as Shopify stores it: up to 40 characters, no comma (Shopify splits tags on commas), no surrounding space,
 * no control or format character (bidi, zero-width).
 */
export const TagSchema = z.string().min(1).max(40).regex(/^[^,\p{Cc}\p{Cf}]+$/u).refine(t => t === t.trim(), 'No surrounding space')
/** 1 to 5 tags, each once (case does not make a new tag in Shopify). */
export const TagsSchema = z.array(TagSchema).min(1).max(5).refine(t => new Set(t.map(x => x.toLowerCase())).size === t.length, 'Each tag once')

export const OrderTagsArgsSchema = z.strictObject({
  orderIds: z.array(z.string().regex(ORDER_ID)).min(1).max(ORDERS_MAX).refine(ids => new Set(ids).size === ids.length, 'Each order once'),
  tags: TagsSchema,
})
export type OrderTagsArgs = z.infer<typeof OrderTagsArgsSchema>

export const orderNumber = (orderId: string): string => orderId.slice(orderId.lastIndexOf('/') + 1)

/** The connected shop, which `resolve` has already required. */
export function shopScope(key: string, f: ResolveFacts): { shop: string } {
  const shop = f.accounts.shopify?.shop
  // `resolve` refuses an account with no shop before it asks for the scope.
  if (!shop) throw new Error(`${key}: scope asked for with no connected shop`)
  return { shop }
}

/**
 * Stage 2 A4 (Fable M5): the tag set as one string, the same for every spelling Shopify treats as the same set:
 * composed (NFC, review round 1: a composed and a decomposed é are one tag), lower-cased (Shopify tags ignore case),
 * sorted, joined by commas (a tag never holds one).
 */
export const canonicalTags = (tags: readonly string[]): string => tags.map(t => t.normalize('NFC').toLowerCase()).sort().join(',')

/**
 * Stage 2 A4: the scope's `tags`, the first 128 bits of SHA-256 over the canonical set, 32 lower-case hex characters
 * whatever the tags. Fixed length so the scope key stays within the audit line's 200-character value (five 40-character
 * tags of non-Latin text would not); a digest, so the key names no tag (the Permissions list takes the names from the
 * grant's own card, `permission_grants.source_action`).
 */
export async function tagsDigest(tags: readonly string[]): Promise<string> {
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalTags(tags))))
  return Array.from(sum.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('')
}

/** Stage 2 A4: the connected shop and the exact tag set, the scope both tag operations share. */
export async function tagsScope(key: string, a: OrderTagsArgs, f: ResolveFacts): Promise<{ shop: string; tags: string }> {
  return { ...shopScope(key, f), tags: await tagsDigest(a.tags) }
}

/** Stage 2 A4 (review round 1): tag calls collect per shop, whatever their tags (`OperationBase.collectScope`). */
export function tagsCollectScope(scope: Readonly<Record<string, string>>): Record<string, string> {
  if (typeof scope.shop !== 'string') throw new Error('tags: a scope with no shop to collect under')
  return { shop: scope.shop }
}

/**
 * Stage 2 A4: the tags as this call spells them, each quoted (review round 1: one tag "VIP and rush" reads as one). A curly
 * quote or backslash inside a tag gets a backslash before it, so each tag's edges are clear (`a”` and `“b` read as
 * `“a\””` and `“\“b”`, not as one tag `a” and “b`). Display only: the stored tag is never changed.
 */
const quotedTags = (tags: readonly string[]): string => andList(tags.map(t => `“${t.replace(/[“”\\]/g, '\\$&')}”`))

/**
 * Stage 2 A4: what "Always allow" covers, in the card's words: "tagging orders “VIP” and “Wholesale”" ("removing the tag
 * “Hold” from orders"), at most so many orders a call, then that other tags still ask.
 */
export function tagsAlways(verb: 'add' | 'remove', a: OrderTagsArgs): AlwaysWords {
  const tags = quotedTags(a.tags)
  const what = verb === 'add' ? `tagging orders ${tags}` : `removing the ${a.tags.length === 1 ? 'tag' : 'tags'} ${tags} from orders`
  return { what, perCall: { one: 'order', many: 'orders' }, note: 'Other tags still ask.' }
}

/**
 * Stage 2 A4: where a tag grant applies, in the Permissions list's words, from the card that made it: "store-a, tag
 * “VIP”", "store-a, tags “VIP” and “Wholesale”".
 */
export const tagsWhere = (shop: string, a: OrderTagsArgs): string => `${shop}, ${a.tags.length === 1 ? 'tag' : 'tags'} ${quotedTags(a.tags)}`

/** One item per order, each the operation's own arguments (N21, N22). */
export const itemsPerOrder = (a: OrderTagsArgs): OrderTagsArgs[] => a.orderIds.map(id => ({ orderIds: [id], tags: a.tags }))

/** "Order 1042 (store-a): add “VIP” and “rush”", or "Orders 1042, 1043 (store-a): ..." naming every order in the call. */
export function tagsItemLine(verb: 'add' | 'remove', a: OrderTagsArgs, f: ResolveFacts): string {
  const shop = f.accounts.shopify?.shop
  const orders = a.orderIds.map(orderNumber).join(', ')
  return `${a.orderIds.length === 1 ? 'Order' : 'Orders'} ${orders}${shop ? ` (${shop})` : ''}: ${verb} ${quotedTags(a.tags)}`
}

/**
 * Stage 1 M3-U (N33): an item as a row: its orders ("Order 1042", "Orders 1042, 1043") and the change ("add “VIP” and “rush”").
 * The number is the order's id, not its name, so it never wears the shop's `#` (#578); the screen shows the order's own
 * name ("#3901") from the item's detail when the store gave it.
 */
export const tagsItemRow = (verb: 'add' | 'remove', a: OrderTagsArgs) =>
  ({ ref: `${a.orderIds.length === 1 ? 'Order' : 'Orders'} ${a.orderIds.map(orderNumber).join(', ')}`, change: `${verb} ${quotedTags(a.tags)}` })

/**
 * Stage 1 M3-U (N33): a batch's title. Every item with the same tags: "Tag 450 orders as “VIP”" ("Remove “VIP” from 450
 * orders"); else "Add tags to 450 orders" ("Remove tags from 450 orders").
 */
export function tagsBatchTitle(verb: 'add' | 'remove', records: number, same: OrderTagsArgs | null): string {
  const orders = countOf(records, 'order', 'orders')
  if (verb === 'add') return same ? `Tag ${orders} as ${quotedTags(same.tags)}` : `Add tags to ${orders}`
  return same ? `Remove ${quotedTags(same.tags)} from ${orders}` : `Remove tags from ${orders}`
}

/** The card: one order in the title as M2's; several orders name their tags in the title and their ids in a line the store's rows replace. */
export function tagsCard(verb: 'Add' | 'Remove', a: OrderTagsArgs): { title: string; lines: string[] } {
  if (a.orderIds.length > 1) return { title: tagsBatchTitle(verb === 'Add' ? 'add' : 'remove', a.orderIds.length, a), lines: [`Orders: ${a.orderIds.map(orderNumber).join(', ')}`] }
  const tags = a.tags.length === 1 ? 'a tag' : `${a.tags.length} tags`
  return { title: `${verb} ${tags} ${verb === 'Add' ? 'to' : 'from'} order ${orderNumber(a.orderIds[0]!)}`, lines: a.tags.map(t => `Tag: ${t}`) }
}

/** Stage 1 M3 (card details): the orders, for their names, customers and totals. */
export const tagsFacts = (a: OrderTagsArgs): FactsWanted => ({ orderIds: [...a.orderIds], variantIds: [] })

/** Stage 1 M3 (card details): one row per order, "#3901 · Alex Moore · $642.10". */
export const tagsDetail = (a: OrderTagsArgs, f: CardFactsView): ActionDetail | null => detailOf(a.orderIds.map(id => orderRow(f, id)))

