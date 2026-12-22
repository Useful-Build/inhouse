// ShipBob's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-15. ShipBob's tools page (https://developer.shipbob.com/mcp-server/tools) names 89 tools by
// title only, each marked Read or Write; the server's own names are from the public tool list of a Claude directory
// listing (agentman.ai, captured 2026-08-16, 72 tools), matched to those titles. A read only where ShipBob marks it Read:
// the estimates return a price or a date and change nothing. `orders-create-order` ships goods to a customer, and a new webhook sends the brand's events to any address, so both are `send`; each cancel and delete is
// `destructive`; every other Write a `write`. `webhooks-get-webhook` asks though ShipBob marks it Read: a webhook's
// address can carry a credential in its query. The 17 tools the page names since that capture (allergens, grouped
// inventory levels, lot exclusions, unidentified receiving orders, holds, line items by SKU, feedback) have no name here,
// so they ask (connections/defaults.ts) until a live sign-in's `tools/list` is reviewed.
// `orders-create-order` also spends real money, so it always asks: the tools page names no charge, but ShipBob bills the
// brand for each order it fulfils (https://developer.shipbob.com/experimental/guides/billing, read 2026-12-22), once it
// ships and not at the call.
import { classes, money, type McpManifest } from './types'

export const SHIPBOB_MANIFEST: McpManifest = {
  endpoint: 'https://api.shipbob.com/developer-api/mcp',
  settings: {},
  tools: classes({
    read: [
      'ask-analytics', 'lookup-order', 'search-shipments', 'find-stalled-shipments', 'find-shipments-with-exception-or-hold',
      'orders-get-store-order-json-by-orderid', 'orders-get-shipping-method', 'orders-get-logs-by-shipmentid',
      'orders-get-logs-by-orderid-shipmentid', 'orders-get-timeline-by-shipmentid', 'orders-get-timeline-by-orderid-shipmentid',
      'orders-estimate-order', 'orders-estimatedeliverydate-order',
      'products-get-product', 'products-get-product-by-productid', 'products-get-variants-by-productid', 'products-get-parent-by-id',
      'products-get-taxonomy', 'products-get-taxonomy-by-id', 'products-get-packaging-requirement',
      'inventory-get-inventory', 'inventory-get-inventory-by-inventoryid', 'inventory-get-inventory-level',
      'inventory-get-inventory-level-by-inventoryid', 'inventory-get-locations', 'inventory-get-locations-by-inventoryid',
      'inventory-get-lots', 'inventory-get-lots-by-inventoryid', 'inventory-history-query-history',
      'receiving-get-receiving', 'receiving-get-receiving-by-id', 'receiving-get-boxes-by-id', 'receiving-get-distributions-by-id',
      'receiving-get-labels-by-id', 'receiving-get-fulfillment-center',
      'returns-get-return', 'returns-get-return-by-id',
      'billing-get-invoices', 'billing-get-transaction-fees', 'billing-get-transactions-by-invoiceid', 'billing-query-transactions',
      'tracking-get-tracking', 'tracking-get-shipments-tracking', 'channels-get-channel', 'locations-get-location',
    ],
    write: [
      'webhooks-get-webhook',
      'orders-batchupdatetrackingupload-shipment', 'orders-bulkupdateshippingservice-shipment', 'orders-updateaddress-shipment-by-shipmentid',
      'orders-updatelineitems-shipment-by-shipmentid',
      'products-create-product', 'products-update-product-by-productid', 'products-create-variants-by-productid',
      'products-update-variants-by-productid', 'products-converttobundle-variant-by-variantid', 'products-merge-variant-by-variantid',
      'products-movevariants-product', 'products-movevariants-product-by-productid',
      'receiving-create-receiving', 'receiving-setexternalsync-receiving', 'returns-create-return', 'returns-update-return-by-id',
    ],
    send: ['orders-create-order', 'webhooks-create-webhook'],
    destructive: [
      'orders-cancel-order-by-orderid', 'orders-cancel-shipment-by-shipmentid', 'orders-cancel-shipment-by-orderid-shipmentid',
      'orders-batchcancel-shipment', 'products-delete-product-by-productid', 'receiving-cancel-receiving-by-id',
      'returns-cancel-return-by-id', 'webhooks-delete-webhook-by-id',
    ],
  }),
  spends: money('orders-create-order'),
}
