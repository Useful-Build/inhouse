// Why the hub refused a Shopify write after reading what the store has now. Each is `upstream_rejected` with that detail,
// which `hubError` (hub/index/errors.ts) puts after the code's fixed text. Nothing was sent.
// - a product setting (hub/packs/ecommerce-shopify/write/ops/product.ts): `already` (it has the value asked for) or
//   `changed` (it is neither that nor the value the write starts from);
// - an order's hold (ops/order-hold.ts): `already_held`, `held_elsewhere` (all of it is held, some of it not by Inhouse), `nothing_to_hold` (all of it shipped or was cancelled),
//   `cannot_hold` (Shopify doesn't let the rest be held now) or, for a release, `no_hold` (none that Inhouse placed);
// - a refund with a restock (ops/refund-create.ts): `shipping_changed` (a line has shipped, or hasn't, against what was
//   approved for it), `restock_part_fulfilled` (a line has units that shipped and units that didn't), `restocked_by_return`
//   (a return already put units of one of its lines back) or `returns_uncounted` (the order's returns can't all be read, so
//   one may have);
// - any refund Shopify won't work out (the same file): `return_processed` (a processed return holds one of its lines) or
//   `refund_refused` (nothing more is known);
// - a collection's products (ops/collection.ts): `automatic` (rules, other collections or an app fill it, even in part), beside `already` and `changed`, which
//   the prices and text of a product (ops/prices.ts, product-text.ts) give too;
// - a discount code (ops/discount.ts): `code_exists` (made already, with these terms), `code_taken` (there with others),
//   `end_passed` (it would have ended before it was made) or, to end one, `code_missing`, `code_ended` or `code_shared` (its
//   discount has other codes);
// - a stock change (ops/inventory.ts): `stock_not_editable` (Shopify doesn't let apps change that item's stock);
// - any change to an order (ops/types.ts `orderUnseen`): `order_out_of_reach` (Shopify didn't show the order, and without
//   the `read_all_orders` permission it never shows one older than 60 days).
// - a return (ops/returns.ts): `return_not_found` (the order has no return of that name) or `return_status` (its status
//   doesn't take the change: an answer to one that isn't waiting for it, or processing one never approved or one Shopify
//   lets no unit of be processed). One that already is what the change would make it is `already`, and `return_units`
//   is processing when its units left aren't the approved ones. `restocked_by_refund`: a refund outside the return
//   already put units of one of its items back. `refunds_uncounted`: the order has more refunds, or one has more lines,
//   than that check reads. `return_closed`: Shopify refused to process a closed return;
// - marking an order shipped (ops/fulfillment.ts): `third_party_ships` (a fulfillment service ships what's left),
//   `cannot_ship` (what's left is on hold or scheduled), `nothing_to_ship` or `several_locations` (its parts sit at more
//   than one location). One with nothing left that has shipped is `already`, or `shipped_without_tracking` when a
//   tracking number was asked for and no shipment has it;
// - a shipment's tracking (ops/fulfillment.ts): `not_shipped`, `tracking_not_found` (the number to replace is on no
//   shipment), `which_tracking` (it isn't clear which shipment or number is meant) or `third_party_ships`. One that
//   already has it is `already`;
// - a cancel (ops/order-cancel.ts): `already_cancelled` (the order was cancelled before this one was sent).
// No imports: the server and the hub's own tests (hub/outbox-entry/shopify-product.test.ts and shopify-order-hold.test.ts,
// which drive the hub's real answers through this) share it.
export const SETTING_REFUSALS = ['already', 'changed', 'already_held', 'held_elsewhere', 'nothing_to_hold', 'cannot_hold', 'no_hold', 'shipping_changed', 'restock_part_fulfilled', 'stock_not_editable', 'order_out_of_reach', 'automatic', 'already_cancelled', 'code_exists', 'code_taken', 'end_passed', 'code_missing', 'code_ended', 'code_shared',
  'return_not_found', 'return_status', 'return_units', 'third_party_ships', 'cannot_ship', 'nothing_to_ship', 'several_locations', 'not_shipped', 'tracking_not_found', 'which_tracking',
  'restocked_by_refund', 'refunds_uncounted', 'return_closed', 'shipped_without_tracking', 'restocked_by_return', 'returns_uncounted', 'return_processed', 'refund_refused'] as const
export type SettingRefusal = (typeof SETTING_REFUSALS)[number]
const PREFIX = 'upstream rejected the request: '

/** Which one, or null for any other answer. */
export const settingRefusalOf = (code: string, message: string | undefined): SettingRefusal | null =>
  code === 'upstream_rejected' ? SETTING_REFUSALS.find(r => message === PREFIX + r) ?? null : null
