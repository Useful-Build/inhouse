// Shopify as the core's read provider (Stage 1 M7-H1, N79; the interface is signin/provider.ts), carried by the Shopify
// connector module (./route.ts). The core reaches Shopify's grant, read, field check and API version only through it.
// Its own file, so signin/providers/shopify.ts stays free of scope/fields.ts and `graphql`: the app's server project
// imports that file (server/outbox/write-safety.property.test.ts) and doesn't install `graphql`.
import type { ReadProvider } from '../../signin/provider'
import { API_VERSION, parseShopifyConfig, requestGrant, sendRead } from '../../signin/providers/shopify'
import { checkShopifyFields } from '../../scope/fields'

export const shopifyReadProvider: ReadProvider = {
  readConfig: parseShopifyConfig,
  apiVersion: API_VERSION,
  checkFields: (document, variables) => checkShopifyFields(document, variables),
  requestGrant,
  sendRead,
}
