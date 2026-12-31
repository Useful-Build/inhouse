// Shopify's write handlers and write-side hooks (Stage 1 M7-H1, N79): what the hub's write and connect paths run for
// Shopify, reached by the core only through hub/packs/writes.ts. Plain functions over env: each core call site checks
// `shopOf` (the write app's config) before it reaches the write SignIn (Stage 2 A0). Never imports ./signin.ts (the
// cycle in N75).
import { homeObject } from '../../../../shared/home-region'
import { movedName } from '../../../signin/move'
import type { PackWriteHandler, PackWriteSide, PackWriteSignInStub } from '../../../outbox-entry/pack-writes'
import type { ShopifyWriteKey } from './ops/index'
import { parseShopifyWriteConfig, SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_SIGNIN_ACCOUNT } from './provider'

/** Every Shopify operation goes to the write SignIn (`deps.shopifyWrite`), which runs every `shopify.` operation (M3-S1). */
const viaWriteSignIn = <K extends ShopifyWriteKey>(key: K): PackWriteHandler<K> => ({ key, run: (deps, input) => deps.shopifyWrite(input) })

/** One entry per `shopify.` write key: a key with no entry fails the typecheck. */
export const SHOPIFY_WRITE_HANDLERS: { readonly [K in ShopifyWriteKey]: PackWriteHandler<K> } = {
  'shopify.order.tag_add': viaWriteSignIn('shopify.order.tag_add'),
  'shopify.order.tag_remove': viaWriteSignIn('shopify.order.tag_remove'),
  'shopify.draft_order.create': viaWriteSignIn('shopify.draft_order.create'),
  'shopify.inventory.restock': viaWriteSignIn('shopify.inventory.restock'),
  'shopify.inventory.reduce': viaWriteSignIn('shopify.inventory.reduce'),
  'shopify.refund.create': viaWriteSignIn('shopify.refund.create'),
  'shopify.product.stop_overselling': viaWriteSignIn('shopify.product.stop_overselling'),
  'shopify.product.allow_overselling': viaWriteSignIn('shopify.product.allow_overselling'),
  'shopify.product.pause_selling': viaWriteSignIn('shopify.product.pause_selling'),
  'shopify.product.resume_selling': viaWriteSignIn('shopify.product.resume_selling'),
  'shopify.order.hold': viaWriteSignIn('shopify.order.hold'),
  'shopify.order.release_hold': viaWriteSignIn('shopify.order.release_hold'),
  'shopify.order.cancel': viaWriteSignIn('shopify.order.cancel'),
  'shopify.discount.create': viaWriteSignIn('shopify.discount.create'),
  'shopify.discount.end': viaWriteSignIn('shopify.discount.end'),
  'shopify.product.change_prices': viaWriteSignIn('shopify.product.change_prices'),
  'shopify.product.edit_text': viaWriteSignIn('shopify.product.edit_text'),
  'shopify.collection.add_products': viaWriteSignIn('shopify.collection.add_products'),
  'shopify.collection.remove_products': viaWriteSignIn('shopify.collection.remove_products'),
  'shopify.return.approve': viaWriteSignIn('shopify.return.approve'),
  'shopify.return.decline': viaWriteSignIn('shopify.return.decline'),
  'shopify.return.process': viaWriteSignIn('shopify.return.process'),
  'shopify.fulfillment.create': viaWriteSignIn('shopify.fulfillment.create'),
  'shopify.fulfillment.update_tracking': viaWriteSignIn('shopify.fulfillment.update_tracking'),
}

export const shopifyWriteSide: PackWriteSide = {
  connectorId: 'shopify',
  accountId: SHOPIFY_WRITE_ACCOUNT,
  // Stage 1 M2-D: the store the write app writes to (its handle only); none when it isn't configured.
  shopOf: env => parseShopifyWriteConfig(env as Parameters<typeof parseShopifyWriteConfig>[0])?.shop ?? null,
  // By its moved name, so the object is made in the home region (signin/move.ts). It holds only a cached client
  // credentials token and the shop's currency, so the new object starts empty and the old one is left as it is.
  writeSignIn: (env): PackWriteSignInStub => homeObject(env.SHOPIFY_WRITE_SIGNIN, movedName(SHOPIFY_WRITE_SIGNIN_ACCOUNT)),
}
