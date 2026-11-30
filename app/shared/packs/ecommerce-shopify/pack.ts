// Stage 1 M7-K (N77): the Shopify pack's data, the same in every bundle. Data only: its write operations' keys, their
// order in `WRITE_OPERATIONS`, titles, tool label and limits. Imports types only.
import type { PackData } from '../types.ts'

export const ECOMMERCE_SHOPIFY = {
  id: 'ecommerce-shopify',
  connectors: ['shopify'],
  operations: [
    { key: 'shopify.order.tag_add', order: 1, title: 'Add tags to orders', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.order.tag_remove', order: 3, title: 'Remove tags from orders', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } }, // M3-S1
    { key: 'shopify.draft_order.create', order: 4, title: 'Create draft orders', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } }, // M3-S1
    { key: 'shopify.inventory.restock', order: 5, title: 'Add stock', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } }, // M3-S2
    { key: 'shopify.inventory.reduce', order: 6, title: 'Remove stock', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } }, // M3-S2
    { key: 'shopify.refund.create', order: 7, title: 'Refund orders', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: true } }, // M3-S2
  ],
} as const satisfies PackData
