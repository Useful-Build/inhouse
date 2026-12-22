// Whether the hub refused a Shopify write because the record moved after the person was shown it: `upstream_rejected` with
// the detail `changed` (hub/packs/ecommerce-shopify/write/ops/product.ts), which `hubError` (hub/index/errors.ts) puts
// after the code's fixed text. Nothing was sent. No imports: the server and the hub's own test
// (hub/outbox-entry/shopify-product.test.ts, which drives the hub's real answers through this) share it.
export const changedSince = (code: string, message: string | undefined): boolean =>
  code === 'upstream_rejected' && message === 'upstream rejected the request: changed'
