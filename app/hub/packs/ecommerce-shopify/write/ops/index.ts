// The hub's Shopify write operations (Stage 1 M3-S1; M3-S2 adds stock and refunds): one line per operation (a shared entry file, plan section 1).
// Typed by `ShopifyWriteKey`, so a `shopify.` key in `WRITE_OPERATIONS` with no entry here fails the typecheck.
import { addToCollection, removeFromCollection } from './collection'
import { discountCreate, discountEnd } from './discount'
import { draftOrderCreate } from './draft-order-create'
import { fulfillmentCreate, trackingUpdate } from './fulfillment'
import { inventoryReduce } from './inventory-reduce'
import { inventoryRestock } from './inventory-restock'
import { orderCancel } from './order-cancel'
import { orderHold, orderReleaseHold } from './order-hold'
import { orderTagAdd } from './order-tag-add'
import { orderTagRemove } from './order-tag-remove'
import { changePrices } from './prices'
import { allowOverselling, pauseSelling, resumeSelling, stopOverselling } from './product'
import { editProductText } from './product-text'
import { refundCreate } from './refund-create'
import { returnApprove, returnDecline, returnProcess } from './returns'
import { prepared, type PreparedShopifyWriteOp, type ShopifyWriteKey } from './types'

export type { ShopifyWriteKey } from './types'

export const SHOPIFY_WRITE_OPS: { readonly [K in ShopifyWriteKey]: PreparedShopifyWriteOp } = {
  'shopify.order.tag_add': prepared(orderTagAdd),
  'shopify.order.tag_remove': prepared(orderTagRemove),
  'shopify.draft_order.create': prepared(draftOrderCreate),
  'shopify.inventory.restock': prepared(inventoryRestock),
  'shopify.inventory.reduce': prepared(inventoryReduce),
  'shopify.refund.create': prepared(refundCreate),
  'shopify.product.stop_overselling': prepared(stopOverselling),
  'shopify.product.allow_overselling': prepared(allowOverselling),
  'shopify.product.pause_selling': prepared(pauseSelling),
  'shopify.product.resume_selling': prepared(resumeSelling),
  'shopify.order.hold': prepared(orderHold),
  'shopify.order.release_hold': prepared(orderReleaseHold),
  'shopify.order.cancel': prepared(orderCancel),
  'shopify.discount.create': prepared(discountCreate),
  'shopify.discount.end': prepared(discountEnd),
  'shopify.product.change_prices': prepared(changePrices),
  'shopify.product.edit_text': prepared(editProductText),
  'shopify.collection.add_products': prepared(addToCollection),
  'shopify.collection.remove_products': prepared(removeFromCollection),
  'shopify.return.approve': prepared(returnApprove),
  'shopify.return.decline': prepared(returnDecline),
  'shopify.return.process': prepared(returnProcess),
  'shopify.fulfillment.create': prepared(fulfillmentCreate),
  'shopify.fulfillment.update_tracking': prepared(trackingUpdate),
}

export const isShopifyWriteKey = (key: string): key is ShopifyWriteKey => Object.hasOwn(SHOPIFY_WRITE_OPS, key)
