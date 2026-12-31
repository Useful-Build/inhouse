// `shopify.order.tag_add` (N9; widened to a list of orders in Stage 1 M3-S1, N21): adds 1 to 5 tags to 1 to 100 orders
// in the brand's connected Shopify store. Scope `{ shop, tags }` (Stage 2 A4: the shop and the
// exact tag set, so "Always allow" covers that set only), one record and one unit per order, no effect flag (a tag
// reaches no customer and moves no money), so a member may ask for it and "Always allow" may cover it within its limits.
// Shared shape: ./shopify-order-tags.ts.
import { itemsPerOrder, OrderTagsArgsSchema, tagsAlways, tagsBatchTitle, tagsCollectScope, tagsCard, tagsDetail, tagsFacts, tagsItemLine, tagsItemRow, tagsScope, tagsWhere, type OrderTagsArgs } from './shopify-order-tags.ts'
import type { OperationEntry } from '../../../outbox/operations/types.ts'

export { OrderTagsArgsSchema as TagAddArgsSchema }
export type TagAddArgs = OrderTagsArgs

export const shopifyOrderTagAdd: OperationEntry<TagAddArgs> & { key: 'shopify.order.tag_add' } = {
  key: 'shopify.order.tag_add',
  tool: 'shopify_order_tag_add',
  description: 'Add 1 to 5 tags to 1 to 100 orders in the connected Shopify store. A person approves it first unless they or an Admin set it to "Always allow"; more than 5 orders at once always needs their OK.',
  promptWords: 'add tags to orders in the Shopify store',
  pageLine: 'Add 1 to 5 tags to orders in Shopify.',
  args: OrderTagsArgsSchema,
  connector: 'shopify',
  scope: (a, f) => tagsScope('shopify.order.tag_add', a, f),
  records: a => a.orderIds.length,
  units: a => a.orderIds.length,
  unitsLabel: 'orders',
  items: itemsPerOrder,
  itemLine: (a, f) => tagsItemLine('add', a, f),
  facts: tagsFacts,
  detail: tagsDetail,
  itemRow: a => tagsItemRow('add', a),
  batchTitle: (c, same) => tagsBatchTitle('add', c.records, same),
  titleKey: '$.tags',
  like: { record: 'orderIds', what: a => tagsAlways('add', a).what },
  effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false },
  memberMay: true,
  reversible: true,
  idempotent: false,
  coalesces: true,
  defaults: { grant: { perDay: 50, unitsMax: 5 }, ceiling: { perDayMax: 200, unitsMax: 100 } },
  card: a => tagsCard('Add', a),
  always: a => tagsAlways('add', a),
  grantWhere: tagsWhere,
  collectScope: tagsCollectScope,
}
