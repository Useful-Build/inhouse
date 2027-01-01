// The fake Shopify write upstream's operations: one line per operation (a shared entry file). No npm packages (bundled into the hub's test build). Imports end in `.js` (resolved to the `.ts` file) so
// both the hub's bundler resolution and the app's nodenext resolution take them.
import { fakeCardOrders, fakeCardOrdersNoCustomer, fakeCardVariants } from './card-facts.js'
import {
  fakeAddToCollection, fakeChangePrices, fakeCollectionJob, fakeCollectionProducts, fakeEditText, fakeProductText, fakeRemoveFromCollection, fakeVariantPrices,
} from './catalog.js'
import { fakeDiscountByCode, fakeDiscountCreate, fakeDiscountEnd } from './discount.js'
import { fakeDraftOrderCreate } from './draft-order-create.js'
import { fakeFulfillmentCreate, fakeOrderShipments, fakeOrderShipping, fakeTrackingUpdate } from './fulfillment.js'
import { fakeInventoryReduce, fakeInventoryRestock } from './inventory.js'
import { fakeOrderCancel, fakeOrderCancelState } from './order-cancel.js'
import { fakeOrderHold, fakeOrderParts, fakeOrderReleaseHold } from './order-hold.js'
import { fakeAllowOverselling, fakePauseSelling, fakeProductStatus, fakeResumeSelling, fakeStopOverselling, fakeVariantPolicy } from './product.js'
import { fakeRefundCreate, fakeRefundSuggestion, fakeShopCurrency } from './refund.js'
import { fakeOrderReturnLines, fakeOrderReturns, fakeProcessedReturnLines, fakeReturnApprove, fakeReturnDecline, fakeReturnProcess } from './returns.js'
import { fakeOrderTagAdd, fakeOrderTagRemove } from './tags.js'
import type { FakeWriteOp } from './types.js'

const OPS = [
  fakeOrderTagAdd,
  fakeOrderTagRemove,
  fakeDraftOrderCreate,
  fakeInventoryRestock,
  fakeInventoryReduce,
  fakeRefundSuggestion, // a query
  fakeRefundCreate,
  fakeShopCurrency, // a query
  fakeCardOrders, // a query
  fakeCardOrdersNoCustomer, // a query
  fakeCardVariants, // a query
  fakeVariantPolicy, // a query
  fakeStopOverselling,
  fakeAllowOverselling,
  fakeProductStatus, // a query
  fakePauseSelling,
  fakeResumeSelling,
  fakeOrderParts, // a query
  fakeOrderHold,
  fakeOrderReleaseHold,
  fakeOrderCancelState, // a query
  fakeOrderCancel,
  fakeDiscountByCode, // a query
  fakeDiscountCreate,
  fakeDiscountEnd,
  fakeVariantPrices, // a query
  fakeChangePrices,
  fakeProductText, // a query
  fakeEditText,
  fakeCollectionProducts, // a query
  fakeCollectionJob, // a query
  fakeAddToCollection,
  fakeRemoveFromCollection,
  fakeOrderReturns, // a query
  fakeReturnApprove,
  fakeReturnDecline,
  fakeOrderReturnLines, // a query
  fakeReturnProcess,
  fakeProcessedReturnLines, // a query
  fakeOrderShipping, // a query
  fakeFulfillmentCreate,
  fakeOrderShipments, // a query
  fakeTrackingUpdate,
] as const

/** The operation keys the fake answers (and keys its faults and call log by). */
export type FakeWriteOperationKey = (typeof OPS)[number]['key']

export const FAKE_WRITE_OPS: readonly FakeWriteOp<FakeWriteOperationKey>[] = OPS
