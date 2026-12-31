// The Shopify pack's data, the same in every bundle. Data only: its reads (key, title, line, step words) and its
// write operations' keys, their order in `WRITE_OPERATIONS`, titles, tool label and limits. Imports types only.
import type { PackData } from '../types.ts'

export const ECOMMERCE_SHOPIFY = {
  id: 'ecommerce-shopify',
  connectors: ['shopify'],
  reads: [
    { key: 'orders_search', title: 'Find orders', text: 'By date, payment, fulfillment, return status or SKU', connector: 'shopify', step: 'Reading orders' },
    { key: 'order_get', title: 'Open an order', text: "One order's items, refunds and returns", connector: 'shopify', step: 'Reading an order' },
    { key: 'products_search', title: 'Find products', text: 'Products and their stock', connector: 'shopify', step: 'Reading products' },
    { key: 'inventory_levels_get', title: 'Check stock', text: 'Stock by location for one SKU', connector: 'shopify', step: 'Checking stock' },
    { key: 'product_get', title: 'Open a product', text: "One product's description, tags, search listing, pictures and prices", connector: 'shopify', step: 'Reading a product' },
    { key: 'collections_search', title: 'Find collections', text: 'Collections by name', connector: 'shopify', step: 'Reading collections' },
    { key: 'collection_get', title: 'Open a collection', text: 'The products in one collection', connector: 'shopify', step: 'Reading a collection' },
    { key: 'refunds_search', title: 'Find refunds', text: 'Refunds made in a date range', connector: 'shopify', step: 'Reading refunds' },
    { key: 'returns_search', title: 'Find returns', text: 'Returns and where each one stands', connector: 'shopify', step: 'Reading returns' },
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
    { key: 'shopify.product.change_prices', order: 14, title: 'Change prices', toolLabel: 'Shopify', limits: { perDay: false, batch: true, money: false } },
    { key: 'shopify.product.edit_text', order: 15, title: 'Change product text', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } },
    { key: 'shopify.collection.add_products', order: 16, title: 'Add products to collections', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } },
    { key: 'shopify.collection.remove_products', order: 17, title: 'Remove products from collections', toolLabel: 'Shopify', limits: { perDay: false, batch: false, money: false } },
  ],
} as const satisfies PackData
