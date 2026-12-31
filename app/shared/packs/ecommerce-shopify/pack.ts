// The Shopify pack's data, the same in every bundle. Data only: its reads (key, title, line, step words) and its
// write operations' keys, their order in `WRITE_OPERATIONS`, titles, tool label and limits. Imports types only.
import type { PackData } from '../types.ts'

export const ECOMMERCE_SHOPIFY = {
  id: 'ecommerce-shopify',
  connectors: ['shopify'],
  reads: [
    { key: 'orders_search', title: 'Find orders', text: 'By date, payment, fulfillment, return status or SKU', connector: 'shopify', step: 'Reading orders' },
    { key: 'order_get', title: 'Open an order', text: "One order's items, refunds and returns", connector: 'shopify', step: 'Reading an order' },
    { key: 'order_tracking_get', title: 'Track an order', text: "One order's shipments: carrier, tracking number and delivery", connector: 'shopify', step: 'Checking tracking' },
    { key: 'products_search', title: 'Find products', text: 'Products and their stock', connector: 'shopify', step: 'Reading products' },
    { key: 'inventory_levels_get', title: 'Check stock', text: 'Stock by location for one SKU', connector: 'shopify', step: 'Checking stock' },
    { key: 'refunds_search', title: 'Find refunds', text: 'Refunds made in a date range', connector: 'shopify', step: 'Reading refunds' },
    { key: 'returns_search', title: 'Find returns', text: 'Returns and where each one stands', connector: 'shopify', step: 'Reading returns' },
    // Each of these three waits on a Shopify permission of its own, which a store may not have given: its line says which.
    { key: 'customer_lookup', title: 'Look up a customer', text: "One customer's name, email, orders and spend. Needs customer access in Shopify", connector: 'shopify', step: 'Looking up a customer', customerDetails: true },
    { key: 'disputes_search', title: 'Find chargebacks', text: 'Open cases and when evidence is due. Needs Shopify Payments dispute access', connector: 'shopify', step: 'Reading chargebacks' },
    { key: 'analytics_query', title: 'Read store analytics', text: 'Sales, visits and conversion. Needs reports access in Shopify', connector: 'shopify', step: 'Reading store analytics' },
  ],
  operations: [
    { key: 'shopify.order.tag_add', order: 1, title: 'Add tags to orders', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.order.tag_remove', order: 3, title: 'Remove tags from orders', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.draft_order.create', order: 4, title: 'Create draft orders', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.inventory.restock', order: 5, title: 'Add stock', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.inventory.reduce', order: 6, title: 'Remove stock', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } },
    { key: 'shopify.refund.create', order: 7, title: 'Refund orders', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: true } },
    { key: 'shopify.product.stop_overselling', order: 8, title: 'Stop overselling', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.product.allow_overselling', order: 9, title: 'Allow overselling', toolLabel: 'Shopify', limits: { perDay: true, batch: true, money: false } },
    { key: 'shopify.product.pause_selling', order: 10, title: 'Pause selling', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } },
    { key: 'shopify.product.resume_selling', order: 11, title: 'Resume selling', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } },
    { key: 'shopify.order.hold', order: 12, title: 'Hold orders', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false }, customerNotTold: true },
    { key: 'shopify.order.release_hold', order: 13, title: 'Release order holds', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false }, customerNotTold: true },
  ],
} as const satisfies PackData
