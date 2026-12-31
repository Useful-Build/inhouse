// Stage 1 M7-S (N75): the installed packs' write operations, listed once. Read only by outbox/operations/index.ts, which
// builds the operation table from these and its own core entries (operationTableOf) and throws when a key has no entry.
// A new pack adds its operation files here and its keys to its data in shared/packs.
import type { OperationEntry } from '../outbox/operations/types.ts'
import { shopifyChangePrices, shopifyCollectionAdd, shopifyCollectionRemove, shopifyEditText } from './ecommerce-shopify/operations/shopify-catalog.ts'
import { shopifyDiscountCreate, shopifyDiscountEnd } from './ecommerce-shopify/operations/shopify-discount.ts'
import { shopifyDraftOrderCreate } from './ecommerce-shopify/operations/shopify-draft-order-create.ts'
import { shopifyInventoryReduce } from './ecommerce-shopify/operations/shopify-inventory-reduce.ts'
import { shopifyInventoryRestock } from './ecommerce-shopify/operations/shopify-inventory-restock.ts'
import { shopifyOrderCancel } from './ecommerce-shopify/operations/shopify-order-cancel.ts'
import { shopifyOrderHold, shopifyOrderReleaseHold } from './ecommerce-shopify/operations/shopify-order-hold.ts'
import { shopifyOrderTagAdd } from './ecommerce-shopify/operations/shopify-order-tag-add.ts'
import { shopifyOrderTagRemove } from './ecommerce-shopify/operations/shopify-order-tag-remove.ts'
import { shopifyAllowOverselling, shopifyPauseSelling, shopifyResumeSelling, shopifyStopOverselling } from './ecommerce-shopify/operations/shopify-product.ts'
import { shopifyFulfillmentCreate, shopifyTrackingUpdate } from './ecommerce-shopify/operations/shopify-fulfillment.ts'
import { shopifyRefundCreate } from './ecommerce-shopify/operations/shopify-refund-create.ts'
import { shopifyReturnApprove, shopifyReturnDecline, shopifyReturnProcess } from './ecommerce-shopify/operations/shopify-returns.ts'

export const PACK_OPERATIONS: readonly OperationEntry[] = [
  shopifyOrderTagAdd,
  shopifyOrderTagRemove, // M3-S1
  shopifyDraftOrderCreate, // M3-S1
  shopifyInventoryRestock, // M3-S2
  shopifyInventoryReduce, // M3-S2
  shopifyRefundCreate, // M3-S2
  shopifyStopOverselling,
  shopifyAllowOverselling,
  shopifyPauseSelling,
  shopifyResumeSelling,
  shopifyOrderHold,
  shopifyOrderReleaseHold,
  shopifyOrderCancel,
  shopifyDiscountCreate,
  shopifyDiscountEnd,
  shopifyChangePrices,
  shopifyEditText,
  shopifyCollectionAdd,
  shopifyCollectionRemove,
  shopifyReturnApprove,
  shopifyReturnDecline,
  shopifyReturnProcess,
  shopifyFulfillmentCreate,
  shopifyTrackingUpdate,
]
