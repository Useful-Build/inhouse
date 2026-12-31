// The fake's order cancel: the query that reads whether an order is cancelled, and the mutation. As Shopify does, the
// mutation only queues the cancel: it answers a job that isn't done, and the order shows `cancelledAt` once the job has
// run. The fake has no clock, so a job runs after `cancelJobReads` reads of its order (0: the next read shows it). An
// order cancelled already, or one the store doesn't hold, is refused with no job. It records what each cancel asked,
// the refund method as it was sent, so a test can say none asked for a refund. No npm packages (bundled into the hub's
// test build).
import type { FakeShopifyWriteUpstream } from '../server.js'
import { obj, type FakeWriteOp } from './types.js'

/** Fixed: the fake has no clock. */
const CANCELLED_AT = '2026-01-01T00:00:00Z'
const REASONS: readonly unknown[] = ['CUSTOMER', 'DECLINED', 'FRAUD', 'INVENTORY', 'OTHER', 'STAFF']

export const fakeOrderCancelState: FakeWriteOp<'shopify.order.cancel_state'> = {
  key: 'shopify.order.cancel_state',
  kind: 'query',
  name: 'OrderCancelState',
  document: () => 'query OrderCancelState($id: ID!) { order(id: $id) { id cancelledAt } }',
  root: 'order',
  cost: () => 1,
  needs: 'read_orders',
  run: (fake, v) => {
    if (!fake.orders.has(String(v.id))) return { order: null }
    const cancel = fake.cancels.find(c => c.orderId === v.id)
    if (cancel === undefined) return { order: { id: v.id, cancelledAt: null } }
    // Each read is a moment later for the job.
    if (cancel.readsLeft > 0) {
      cancel.readsLeft -= 1
      return { order: { id: v.id, cancelledAt: null } }
    }
    return { order: { id: v.id, cancelledAt: CANCELLED_AT } }
  },
}

export const fakeOrderCancel: FakeWriteOp<'shopify.order.cancel'> = {
  key: 'shopify.order.cancel',
  kind: 'mutation',
  name: 'OrderCancel',
  document: () => `mutation OrderCancel($orderId: ID!, $reason: OrderCancelReason!, $restock: Boolean!, $notifyCustomer: Boolean!, $refundMethod: OrderCancelRefundMethodInput!) {
    orderCancel(orderId: $orderId, reason: $reason, restock: $restock, notifyCustomer: $notifyCustomer, refundMethod: $refundMethod) {
      job { id done }
      orderCancelUserErrors { field message code }
    }
  }`,
  root: 'orderCancel',
  cost: () => 10,
  needs: 'write_orders',
  run(fake: FakeShopifyWriteUpstream, v, refuse) {
    const refused = (field: string[], message: string, code: string) => ({ orderCancel: { job: null, orderCancelUserErrors: [{ field, message, code }] } })
    if (refuse) return refused(['orderId'], 'Refused by fake write upstream (orderCancel)', 'INVALID')
    const orderId = String(v.orderId)
    if (!fake.orders.has(orderId)) return refused(['orderId'], 'Order does not exist', 'NOT_FOUND')
    if (fake.cancels.some(c => c.orderId === orderId)) return refused(['orderId'], 'Cannot cancel an order that has already been canceled', 'INVALID')
    if (!REASONS.includes(v.reason) || typeof v.restock !== 'boolean' || typeof v.notifyCustomer !== 'boolean') return refused(['reason'], 'Not accepted by the fake', 'INVALID')
    const method = obj(v.refundMethod)
    fake.cancels.push({
      orderId, reason: String(v.reason), restock: v.restock, notifyCustomer: v.notifyCustomer,
      refunded: method.originalPaymentMethodsRefund === true || (method.storeCreditRefund ?? null) !== null,
      readsLeft: fake.cancelJobReads,
    })
    return { orderCancel: { job: { id: `gid://shopify/Job/${fake.cancels.length}`, done: false }, orderCancelUserErrors: [] } }
  },
}
