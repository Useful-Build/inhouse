// The permission a Shopify store hasn't given Inhouse, read back from the hub's answer. The hub refuses an operation whose
// permission is missing with `scope_mismatch` and the detail `missing write_products`
// (hub/packs/ecommerce-shopify/write/core.ts), which `hubError` (hub/index/errors.ts) puts after the code's fixed text.
// The outbox keeps the name so the card and the agent can say which permission an Admin must add. No imports: the server
// and the hub's own test (hub/outbox-entry/shopify-scopes.test.ts, which drives the hub's real answers through this) share it.

/** The whole message, with one Shopify write permission in it and nothing else, so no other text ever reaches a card. */
const MESSAGE = /^granted scopes do not match the connector: missing (write_[a-z_]{1,60})$/

/** The one missing permission, or null for any other answer (several missing, or one too many). */
export const missingScopeOf = (code: string, message: string | undefined): string | null =>
  code === 'scope_mismatch' && message !== undefined ? MESSAGE.exec(message)?.[1] ?? null : null
