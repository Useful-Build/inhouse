// Shopify as the core's read provider (the interface is signin/provider.ts), carried by the Shopify
// connector module (./route.ts). The core reaches Shopify's grant, read, field check and API version only through it.
// Its own file, so packs/ecommerce-shopify/signin/provider.ts stays free of scope/fields.ts and `graphql`: the app's server project
// imports that file (server/outbox/write-safety/test-support.ts) and doesn't install `graphql`.
import type { ReadProvider } from '../../signin/provider'
import { API_VERSION, parseShopifyConfig, requestGrant, sendRead } from './signin/provider'
import { checkShopifyFields } from './scope/fields'
import { widenSearchBounds } from './scope/widen-bounds'
import { cardStockRead, readCardStock } from './card-stock'
import { shopifyProtectedRead } from './scope/protected-reads'

export const shopifyReadProvider: ReadProvider = {
  readConfig: parseShopifyConfig,
  apiVersion: API_VERSION,
  checkFields: (document, variables) => checkShopifyFields(document, variables),
  prepareRead: widenSearchBounds,
  requestGrant,
  sendRead,
  cardStockRead,
  readCardStock,
  protectedRead: shopifyProtectedRead,
}
