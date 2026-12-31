// Cancel one order (`orderCancel`, `write_orders`). It can't be undone, and it never refunds: money leaves only through
// `shopify.refund.create`, with its idempotency key and its limits. Every call sends Shopify's own "no refund" form,
// `refundMethod: { originalPaymentMethodsRefund: false }`, as a constant: nothing in the arguments can change it, and
// leaving the method out isn't documented to mean the same. Shopify still releases a payment that was only authorized
// and never charged, whatever the method says.
//
// Up to three kinds of request per hub call, and the mutation at most once:
// 1. Lookup (a query): refused, `sent: 'no'`, when Shopify doesn't show the order (`not_found`, or `order_out_of_reach`
//    under a grant that can't read orders older than 60 days) or it is cancelled already (`already_cancelled`), so a
//    second try sends nothing once the order shows cancelled. While Shopify's job is still queued the order reads as
//    open, so a try made then sends the cancel again: it can't refund either, and Shopify refuses or repeats it.
// 2. The mutation. Shopify only queues the cancel: its answer is a job, `done: false`. User errors with no job mean
//    nothing was queued (`sent: 'no'`), unless one is Shopify's own internal error. An answer with a job proves nothing
//    yet, so it reads as unclear.
// 3. Read back (the lookup's query again, core.ts `#readBack`): the cancel is done only when the order shows
//    `cancelledAt`. It is asked after any unclear send, a queued job and a 5xx alike. An order that still isn't cancelled
//    stays `sent: 'unknown'`, never `'no'`: a job still queued looks the same as one that never started.
// `orderCancel` takes no idempotency key on 2026-10, so nothing is ever sent again.
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/orderCancel (`refund` is deprecated; "Cancel without
//   refund" sends `originalPaymentMethodsRefund: false`; `job` is null beside an error; authorized payments are voided
//   "regardless of this setting"; `notifyCustomer` is false by default; no `@idempotent`)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderCancelReason and .../enums/OrderCancelUserErrorCode
// - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Job (`done`) and .../objects/Order (`cancelledAt`)
import { z } from 'zod'
import type { WriteResult } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { writeErr, type LookupDoc } from '../provider'
import { orderUnseen, rootOutcome, type LookupVerdict, type ShopifyWriteOp } from './types'

const ORDER_GID = /^gid:\/\/shopify\/Order\/([1-9]\d{0,19})$/

/** Shopify's `OrderCancelReason`, by the word a person approves. */
const REASONS = { customer: 'CUSTOMER', inventory: 'INVENTORY', fraud: 'FRAUD', declined: 'DECLINED', staff: 'STAFF', other: 'OTHER' } as const

/** Strict, and with no refund field: one named here would be refused before any request. An absent `notifyCustomer` is no email. */
export const OrderCancelArgsSchema = z.strictObject({
  orderId: z.string().regex(ORDER_GID),
  reason: z.enum(['customer', 'inventory', 'fraud', 'declined', 'staff', 'other']),
  restock: z.boolean(),
  notifyCustomer: z.boolean().default(false),
})
export type OrderCancelArgs = z.infer<typeof OrderCancelArgsSchema>

/** Shopify's "no refund", sent with every cancel. */
export const NO_REFUND = { originalPaymentMethodsRefund: false } as const

export const ORDER_CANCEL_STATE_QUERY = `query OrderCancelState($id: ID!) {
  order(id: $id) {
    id
    cancelledAt
  }
}`

export const ORDER_CANCEL_MUTATION = `mutation OrderCancel($orderId: ID!, $reason: OrderCancelReason!, $restock: Boolean!, $notifyCustomer: Boolean!, $refundMethod: OrderCancelRefundMethodInput!) {
  orderCancel(orderId: $orderId, reason: $reason, restock: $restock, notifyCustomer: $notifyCustomer, refundMethod: $refundMethod) {
    job {
      id
      done
    }
    orderCancelUserErrors {
      field
      message
      code
    }
  }
}`

const zState = z.object({ id: z.string(), cancelledAt: z.string().min(1).nullable() })
const stateDoc = (a: OrderCancelArgs): LookupDoc => ({ query: ORDER_CANCEL_STATE_QUERY, variables: { id: a.orderId } })
/** Whether the order is cancelled now; null when the answer doesn't say (no such order, another order's, or unreadable). */
function cancelled(data: Record<string, unknown>, orderId: string): boolean | null {
  const parsed = zState.safeParse(data.order)
  return parsed.success && parsed.data.id === orderId ? parsed.data.cancelledAt !== null : null
}

const refuse = (detail: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } })

/** What went out, for the card: that no money moved, and the restock and the email as they were asked (only the cancel is read back). */
const ref = (a: OrderCancelArgs): string =>
  `order ${ORDER_GID.exec(a.orderId)![1]} cancelled, no refund, ${a.restock ? 'restock asked for' : 'no restock'}${a.notifyCustomer ? ', Shopify asked to email the customer' : ''}`

export const orderCancel: ShopifyWriteOp<OrderCancelArgs, null> & { key: 'shopify.order.cancel' } = {
  key: 'shopify.order.cancel',
  scope: 'write_orders',
  idempotent: false,
  args: OrderCancelArgsSchema,
  lookup: {
    document: stateDoc,
    decide(data, a, granted) {
      if (data.order === null) return { ok: false, result: orderUnseen(granted, 'not_found') }
      const is = cancelled(data, a.orderId)
      if (is === null) return { ok: false, result: { ok: false, error: lookupError('upstream_unavailable'), sent: 'no' } }
      return is ? refuse('already_cancelled') : { ok: true, value: null }
    },
  },
  document: a => ({
    query: ORDER_CANCEL_MUTATION,
    variables: { orderId: a.orderId, reason: REASONS[a.reason], restock: a.restock, notifyCustomer: a.notifyCustomer, refundMethod: NO_REFUND },
  }),
  read(data): WriteResult {
    const payload = data.orderCancel as { job?: unknown; orderCancelUserErrors?: unknown } | null | undefined
    const errors = payload?.orderCancelUserErrors
    // Shopify's own failure may have come after the job was queued, and an error with no code could be that one.
    const internal = Array.isArray(errors) && errors.some(e => typeof e?.code !== 'string' || e.code === 'INTERNAL_ERROR')
    // A job is never proof (`isDone` is false): only the order read back is.
    const outcome = rootOutcome({ job: payload?.job, userErrors: errors }, 'job', () => false)
    return outcome === 'refused' && !internal ? writeErr('upstream_rejected', 'no') : writeErr('upstream_unavailable', 'unknown', 'cancel not finished')
  },
  readBack: {
    document: stateDoc,
    settled: (data, a) => (cancelled(data, a.orderId) === true ? { ok: true, value: { ref: ref(a) } } : null),
  },
}
