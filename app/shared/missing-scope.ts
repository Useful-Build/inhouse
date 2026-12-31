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

/**
 * The same for a read, from a field of its own: the hub refuses a read tool whose permission the store hasn't given with
 * `missingScope` set to that permission (hub/index/errors.ts `scopeMissing`, from the connector's own scope list). The
 * message is never read for it. Only a read permission's plain name counts, so the agent is told that name and nothing
 * else a field could carry.
 */
const READ_SCOPE = /^read_[a-z_]{1,64}$/

/** The one read permission the store hasn't given, or null for any other answer. */
export const missingReadScopeOf = (refused: { code: string; missingScope?: unknown }): string | null =>
  refused.code === 'scope_mismatch' && typeof refused.missingScope === 'string' && READ_SCOPE.test(refused.missingScope) ? refused.missingScope : null
