// Stage 1 M7-S (N75): the installed packs' webhook handlers. Read only by routes.ts, which keeps the route rows and the
// access-matrix rows (the trust lists); a pack supplies handlers only.
export { customersDataRequest, customersRedact, shopRedact } from './ecommerce-shopify/privacy/handler.ts'
export { closePrivacyRequest } from './ecommerce-shopify/privacy/close.ts'
