// The Shopify connector: eleven read tools over the Admin GraphQL API, pinned to 2026-10, plus three
// server-only figure reads that return sums (tools/figures-*.ts) and two stock reads (tools/stock-*.ts).
// Docs read 2026-11-20: https://shopify.dev/docs/api/usage/access-scopes (each scope below is needed by a tool:
// read_orders for orders and refunds, read_products for products and variants, read_inventory for stock,
// read_locations for a level's location name, read_returns for returns). read_all_orders only widens read_orders to orders
// older than 60 days (docs read 2026-12-30). read_discounts is for discount codes (docs read 2026-12-31).
// Three more read tools each wait on an optional scope of their own (protected-documents.ts): customer_lookup on
// read_customers, disputes_search on read_shopify_payments_disputes, analytics_query on read_reports. A store that
// hasn't granted one lists its tool as waiting on that permission and never runs it, and its grant still passes.
import type { ConnectorModule } from '../../registry/registry'
import { shopifyReadProvider } from './read-provider'
import { SHOPIFY_API_VERSION, SHOPIFY_READ_OPTIONAL_SCOPES, SHOPIFY_READ_SCOPES } from './documents'
import { analyticsQuery } from './tools/analytics-query'
import { collectionGet } from './tools/collection-get'
import { collectionsSearch } from './tools/collections-search'
import { customerLookup } from './tools/customer-lookup'
import { discountsSearch } from './tools/discounts-search'
import { disputesSearch } from './tools/disputes-search'
import { figuresRefundsPage } from './tools/figures-refunds-page'
import { figuresSalesPage } from './tools/figures-sales-page'
import { figuresWaitingPage } from './tools/figures-waiting-page'
import { inventoryLevelsGet } from './tools/inventory-levels-get'
import { orderGet } from './tools/order-get'
import { orderTrackingGet } from './tools/order-tracking-get'
import { ordersSearch } from './tools/orders-search'
import { productGet } from './tools/product-get'
import { productsSearch } from './tools/products-search'
import { refundsSearch } from './tools/refunds-search'
import { returnsSearch } from './tools/returns-search'
import { stockLevelsPage } from './tools/stock-levels-page'
import { stockSalesPage } from './tools/stock-sales-page'

/**
 * A grant passes with the required list and any of the optional ones beside it. No write_*. `read_customers` opens
 * customer_lookup alone: no script's document can read a customer with it (scope/fields.ts still refuses every customer
 * field).
 */
export const shopifyConnector: ConnectorModule = {
  id: 'shopify',
  accountId: 'shopify:store',
  apiVersion: SHOPIFY_API_VERSION,
  scopes: { read: [...SHOPIFY_READ_SCOPES, ...SHOPIFY_READ_OPTIONAL_SCOPES], required: SHOPIFY_READ_SCOPES },
  tools: [ordersSearch, orderGet, orderTrackingGet, refundsSearch, returnsSearch, productsSearch, inventoryLevelsGet, productGet, collectionsSearch, collectionGet, discountsSearch, figuresSalesPage, figuresRefundsPage, figuresWaitingPage, stockSalesPage, stockLevelsPage, customerLookup, disputesSearch, analyticsQuery],
  // The core's sign-in and readiness reach Shopify's grant, read and field check only through this.
  provider: shopifyReadProvider,
}
