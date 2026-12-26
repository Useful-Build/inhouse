// What the hub says when it held (or released) only some of an order's parts, read back from its answer. Shopify splits an
// order into fulfillment orders by who ships them, each held on its own (hub/packs/ecommerce-shopify/write/ops/order-hold.ts).
// The hub answers `sent: 'unknown'` with the detail `part held; holds 501,502; missing write_third_party_fulfillment_orders`,
// which `hubError` (hub/index/errors.ts) puts after the code's fixed text. The outbox keeps it for the person who checks.
// No imports: the server and the hub's own test (hub/outbox-entry/shopify-order-hold.test.ts, which drives the hub's real
// answers through this) share it.

/** The most a stored ref holds (server/outbox/hub-call.ts cuts it there). */
export const REF_MAX = 200

/** `others`: another app or a person holds some of the order. `shipped`: part of it had already left. `holds`: the Shopify ids of the holds placed or released. `missingScope`: the permission that hides another part, when one is missing. */
export interface OrderPart { did: 'held' | 'released'; holds: string[]; missingScope?: string; others?: true; shipped?: true }

const MESSAGE = /^upstream rejected the request: part (held|released); holds (\d{1,20}(?:,\d{1,20})*)(; others)?(; shipped)?(?:; missing (write_[a-z_]{1,60}))?$/

/** What was done to part of the order, or null for any other answer: only digits and a permission's name are ever kept. */
export function orderPartOf(code: string, message: string | undefined): OrderPart | null {
  const m = code === 'upstream_rejected' && message !== undefined ? MESSAGE.exec(message) : null
  return m === null ? null : { did: m[1] as OrderPart['did'], holds: m[2]!.split(','), ...(m[3] !== undefined ? { others: true as const } : {}), ...(m[4] !== undefined ? { shipped: true as const } : {}), ...(m[5] !== undefined ? { missingScope: m[5] } : {}) }
}

/** The words a hold's ref carries when some of the order had already left: Today reads them back from the stored ref. */
export const PART_ALREADY_SHIPPED = 'part of it had already shipped'
/** The same as its own sentence, after a hold that's done or only partly done. */
export const PART_SHIPPED_LINE = 'Part of it had already shipped.'
export const saysShipped = (text: string | null | undefined): boolean => text?.toLowerCase().includes(PART_ALREADY_SHIPPED) === true
