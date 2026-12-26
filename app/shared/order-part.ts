// What the hub says when it held (or released) only some of an order's parts, read back from its answer. Shopify splits an
// order into fulfillment orders by who ships them, each held on its own (hub/packs/ecommerce-shopify/write/ops/order-hold.ts).
// The hub answers `sent: 'unknown'` with the detail `part held; holds 501,502; missing write_third_party_fulfillment_orders`,
// which `hubError` (hub/index/errors.ts) puts after the code's fixed text. The outbox keeps it for the person who checks.
// No imports: the server and the hub's own test (hub/outbox-entry/shopify-order-hold.test.ts, which drives the hub's real
// answers through this) share it.

/** `holds`: the Shopify ids of the holds placed or released. `missingScope`: the permission that hides another part, when one is missing. */
export interface OrderPart { did: 'held' | 'released'; holds: string[]; missingScope?: string }

const MESSAGE = /^upstream rejected the request: part (held|released); holds (\d{1,20}(?:,\d{1,20})*)(?:; missing (write_[a-z_]{1,60}))?$/

/** What was done to part of the order, or null for any other answer: only digits and a permission's name are ever kept. */
export function orderPartOf(code: string, message: string | undefined): OrderPart | null {
  const m = code === 'upstream_rejected' && message !== undefined ? MESSAGE.exec(message) : null
  return m === null ? null : { did: m[1] as OrderPart['did'], holds: m[2]!.split(','), ...(m[3] !== undefined ? { missingScope: m[3] } : {}) }
}

/** The words a hold's ref carries when some of the order had already left: Today reads them back from the stored ref. */
export const PART_ALREADY_SHIPPED = 'part of it had already shipped'
