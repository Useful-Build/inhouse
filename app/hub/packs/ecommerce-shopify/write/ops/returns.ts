// A return request approved or declined, and a return processed with its items put back in stock (`write_returns`, an
// optional scope). The agent's reads name a return by its order and its own name ("#1001-R1"), so each write reads the
// order's returns first, finds that one and sends one mutation.
//
// What each lookup refuses, `sent: 'no'`:
// - the order isn't shown (`not_found`, or `order_out_of_reach`) or has no return of that name (`return_not_found`);
// - the return already is what the write would make it (`already`): approved, declined, or with nothing left to process.
//   A send that came back unclear is settled by this same read on the next try, so nothing is ever sent twice;
// - the return's status doesn't take the write (`return_status`): an answer to one that isn't waiting for it, or
//   processing one that was never approved;
// - processing: the units Shopify can still process aren't the units approved (`return_units`), or it lets none be
//   processed though some are left (`return_status`, never `already`: that one reads as done);
// - processing: a refund made outside any return already restocked shipped units of an order line this return still
//   holds (`restocked_by_refund`). Those may be these very units, and processing would put them back a second time.
//   An order with more refunds, or a refund with more lines, than this reads can't be checked (`refunds_uncounted`):
//   it is processed in Shopify. Stock added by a plain stock change can't be seen here: no read ties it to a return.
// A closed return is let through, and one Shopify then refuses is `return_closed`: it may need reopening there first.
//
// Processing never refunds. `returnProcess` can (`financialTransfer`, `refundShipping`, `refundDuties`, `tipLineId`), and
// none of those is ever built here: money leaves through the refund operation alone. Every unit is restocked
// (`RESTOCKED`) at the one approved location, against the return's own reverse fulfillment lines; units those lines
// can't take any more (someone disposed of them already) stop the write rather than be restocked twice.
//
// Shopify's emails (approved, declined, processed) are sent only when the approved arguments ask (`notifyCustomer`), and
// false is always sent, never left to a default. Each mutation answers with the return as it is after it, and that
// read-back is what counts as done: none of them starts a job.
//
// Neither mutation takes an idempotency key on 2026-10 (`returnProcess` does from 2027-01).
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/returnApproveRequest and .../input-objects/ReturnApproveRequestInput
//   (`notifyCustomer` defaults to false; only a REQUESTED return is approved, else INVALID_STATE)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/returnDeclineRequest, .../input-objects/ReturnDeclineRequestInput
//   and .../enums/ReturnDeclineReason (`declineNote` is what the customer is sent, at most 500 characters)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/returnProcess, .../input-objects/ReturnProcessInput,
//   .../input-objects/ReturnProcessReturnLineItemInput and .../input-objects/ReverseFulfillmentOrderDisposeInput
//   (`locationId` is required for RESTOCKED)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Return, .../enums/ReturnStatus, .../objects/ReturnLineItem
//   (`processableQuantity`) and .../objects/ReverseFulfillmentOrderLineItem (`totalQuantity`, `dispositions`)
// - https://shopify.dev/docs/apps/build/orders-fulfillment/returns-apps/build-return-management (a return closes once
//   every item is processed)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order (`refunds(first:)` is a plain list),
//   .../objects/Refund (`return`: "The return associated with the refund", null for one made by itself),
//   .../objects/RefundLineItem (`restocked`, `restockType`, `lineItem`), .../enums/RefundLineItemRestockType (RETURN is
//   for "line items that were fulfilled") and .../objects/FulfillmentLineItem (`lineItem`)
import { z } from 'zod'
import type { WriteResult } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { writeErr, type LookupDoc } from '../provider'
import { orderUnseen, rootOutcome, type LookupVerdict, type ShopifyWriteKey, type ShopifyWriteOp } from './types'

const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9]\d{0,19}$/
const RETURN_GID = /^gid:\/\/shopify\/Return\/[1-9]\d{0,19}$/
const RETURN_LINE_GID = /^gid:\/\/shopify\/ReturnLineItem\/[1-9]\d{0,19}$/
const REVERSE_LINE_GID = /^gid:\/\/shopify\/ReverseFulfillmentOrderLineItem\/[1-9]\d{0,19}$/
const LOCATION_GID = /^gid:\/\/shopify\/Location\/([1-9]\d{0,19})$/
/** A return's name as Shopify gives it ("#1001-R1"): one short line of plain characters. */
const RETURN_NAME = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,40}$/u
/** What the customer is sent with a decline: up to 500 characters, line breaks allowed, no other control or format character. */
const NOTE_RE = /^[^\p{Cc}\p{Cf}]*(?:\n[^\p{Cc}\p{Cf}]*)*$/u
/** The most units one return's processing restocks. */
export const RETURN_UNITS_MAX = 10_000

const named = { orderId: z.string().regex(ORDER_GID), returnName: z.string().regex(RETURN_NAME), notifyCustomer: z.boolean().default(false) }
export const ReturnApproveArgsSchema = z.strictObject(named)
export type ReturnApproveArgs = z.infer<typeof ReturnApproveArgsSchema>
export const ReturnDeclineArgsSchema = z.strictObject({
  ...named,
  reason: z.enum(['return_period_ended', 'final_sale', 'other']),
  note: z.string().min(1).max(500).regex(NOTE_RE).optional(),
})
export type ReturnDeclineArgs = z.infer<typeof ReturnDeclineArgsSchema>
/** `units`: every unit of the return Shopify can still process, which is what gets restocked. */
export const ReturnProcessArgsSchema = z.strictObject({ ...named, locationId: z.string().regex(LOCATION_GID), units: z.int().min(1).max(RETURN_UNITS_MAX) })
export type ReturnProcessArgs = z.infer<typeof ReturnProcessArgsSchema>

const STATUSES = ['REQUESTED', 'OPEN', 'CLOSED', 'DECLINED', 'CANCELED'] as const
type Status = (typeof STATUSES)[number]

const refuse = (detail: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } })
const unread = (step: 'shape' | 'more_returns' | 'more_lines' | 'dispositions'): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: lookupError('upstream_unavailable', step), sent: 'no' } })
const finish = (outcome: ReturnType<typeof rootOutcome>, ref: string): WriteResult =>
  outcome === 'done' ? { ok: true, value: { ref } } : outcome === 'refused' ? writeErr('upstream_rejected', 'no') : writeErr('upstream_unavailable', 'unknown')

const zPage = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node), pageInfo: z.object({ hasNextPage: z.boolean() }) })
const zCount = z.number().int().min(0)
const zReturn = z.object({ id: z.string().regex(RETURN_GID), name: z.string(), status: z.enum(STATUSES) })

/** The return the arguments name, or why nothing is sent. A name cut off by the page can't be told from one that isn't there. */
function findReturn<T extends z.infer<typeof zReturn>>(data: Record<string, unknown>, a: { orderId: string; returnName: string }, granted: readonly string[], node: z.ZodType<T>): LookupVerdict<T> {
  if (data.order === null) return { ok: false, result: orderUnseen(granted, 'not_found') }
  const parsed = z.object({ id: z.string(), returns: zPage(node) }).safeParse(data.order)
  if (!parsed.success || parsed.data.id !== a.orderId) return unread('shape')
  const found = parsed.data.returns.nodes.filter(r => r.name === a.returnName)
  if (found.length > 1) return unread('shape')
  if (found.length === 1) return { ok: true, value: found[0]! }
  return parsed.data.returns.pageInfo.hasNextPage ? unread('more_returns') : refuse('return_not_found')
}

/** An order has few returns: the page is far above any real count, and a return past it is never guessed at. */
const REQUEST_PAGE = 20
export const ORDER_RETURNS_QUERY = `query OrderReturns($id: ID!, $returns: Int!) {
  order(id: $id) {
    id
    returns(first: $returns) {
      nodes {
        id
        name
        status
      }
      pageInfo {
        hasNextPage
      }
    }
  }
}`
const returnsDoc = (a: { orderId: string }): LookupDoc => ({ query: ORDER_RETURNS_QUERY, variables: { id: a.orderId, returns: REQUEST_PAGE } })

type Named = { orderId: string; returnName: string; notifyCustomer: boolean }
/** One answer to a return request: the mutation, the status it leaves and the statuses that mean it was given before. */
function answerRequest<K extends ShopifyWriteKey, A extends Named>(key: K, args: z.ZodType<A>, m: {
  name: string; field: string; inputType: string; to: Status; already: readonly Status[]
  input(a: A): Record<string, unknown>; ref(a: A): string
}): ShopifyWriteOp<A, { returnId: string }> & { key: K } {
  return {
    key,
    scope: 'write_returns',
    idempotent: false,
    args,
    lookup: {
      document: returnsDoc,
      decide(data, a, granted) {
        const r = findReturn(data, a, granted, zReturn)
        if (!r.ok) return r
        if (r.value.status === 'REQUESTED') return { ok: true, value: { returnId: r.value.id } }
        return refuse(m.already.includes(r.value.status) ? 'already' : 'return_status')
      },
    },
    document: (a, { looked }) => ({
      query: `mutation ${m.name}($input: ${m.inputType}!) {
  ${m.field}(input: $input) {
    return {
      id
      status
    }
    userErrors {
      field
      message
    }
  }
}`,
      variables: { input: { id: looked.returnId, notifyCustomer: a.notifyCustomer, ...m.input(a) } },
    }),
    read: (data, a, looked) => finish(
      rootOutcome(data[m.field], 'return', r => { const after = zReturn.pick({ id: true, status: true }).safeParse(r); return after.success && after.data.id === looked.returnId && after.data.status === m.to }),
      `${m.ref(a)}${a.notifyCustomer ? ', Shopify was asked to email the customer' : ''}`,
    ),
  }
}

export const returnApprove = answerRequest('shopify.return.approve', ReturnApproveArgsSchema, {
  name: 'ReturnApprove', field: 'returnApproveRequest', inputType: 'ReturnApproveRequestInput',
  // An approved return is open, and closed once it's done: either way the approval was given.
  to: 'OPEN', already: ['OPEN', 'CLOSED'],
  input: () => ({}),
  ref: a => `return ${a.returnName} approved`,
})

const DECLINE_REASONS = { return_period_ended: 'RETURN_PERIOD_ENDED', final_sale: 'FINAL_SALE', other: 'OTHER' } as const
export const returnDecline = answerRequest('shopify.return.decline', ReturnDeclineArgsSchema, {
  name: 'ReturnDecline', field: 'returnDeclineRequest', inputType: 'ReturnDeclineRequestInput',
  to: 'DECLINED', already: ['DECLINED'],
  // Shopify refuses a blank note, so none is sent without one.
  input: a => ({ declineReason: DECLINE_REASONS[a.reason], ...(a.note !== undefined ? { declineNote: a.note } : {}) }),
  ref: a => `return ${a.returnName} declined`,
})

/** The page sizes keep the query near 800 of Shopify's 1,000 points for one query. `refunds` is a list with no page info: one that comes back full may have been cut. */
const PAGES = { returns: 5, lines: 15, reverse: 2, reverseLines: 15, refunds: 6, refundLines: 10 } as const
export const ORDER_RETURN_LINES_QUERY = `query OrderReturnLines($id: ID!, $returns: Int!, $lines: Int!, $reverse: Int!, $reverseLines: Int!, $refunds: Int!, $refundLines: Int!) {
  order(id: $id) {
    id
    refunds(first: $refunds) {
      return {
        id
      }
      refundLineItems(first: $refundLines) {
        nodes {
          quantity
          restocked
          restockType
          lineItem {
            id
          }
        }
        pageInfo {
          hasNextPage
        }
      }
    }
    returns(first: $returns) {
      nodes {
        id
        name
        status
        returnLineItems(first: $lines) {
          nodes {
            ... on ReturnLineItem {
              id
              processableQuantity
              unprocessedQuantity
              fulfillmentLineItem {
                id
                lineItem {
                  id
                }
              }
            }
          }
          pageInfo {
            hasNextPage
          }
        }
        reverseFulfillmentOrders(first: $reverse) {
          nodes {
            lineItems(first: $reverseLines) {
              nodes {
                id
                totalQuantity
                fulfillmentLineItem {
                  id
                }
                dispositions {
                  quantity
                }
              }
              pageInfo {
                hasNextPage
              }
            }
          }
          pageInfo {
            hasNextPage
          }
        }
      }
      pageInfo {
        hasNextPage
      }
    }
  }
}`

const zFulfilled = z.object({ id: z.string() })
const zLine = z.object({ id: z.string().regex(RETURN_LINE_GID), processableQuantity: zCount, unprocessedQuantity: zCount, fulfillmentLineItem: zFulfilled.extend({ lineItem: z.object({ id: z.string() }) }) })
const zReverseLine = z.object({ id: z.string().regex(REVERSE_LINE_GID), totalQuantity: zCount, fulfillmentLineItem: zFulfilled.nullable(), dispositions: z.array(z.object({ quantity: zCount })) })
const zReturnLines = zReturn.extend({ returnLineItems: zPage(zLine), reverseFulfillmentOrders: zPage(z.object({ lineItems: zPage(zReverseLine) })) })

type Disposition = { reverseFulfillmentOrderLineItemId: string; quantity: number; locationId: string; dispositionType: 'RESTOCKED' }
/** `closed`: the return was closed when read. Shopify may want it reopened before it takes this. */
type ToProcess = { returnId: string; closed: boolean; lines: { id: string; quantity: number; dispositions: Disposition[] }[] }
const zRefunds = z.object({
  refunds: z.array(z.object({
    return: z.object({ id: z.string() }).nullable(),
    refundLineItems: zPage(z.object({ quantity: zCount, restocked: z.boolean(), restockType: z.string(), lineItem: z.object({ id: z.string() }) })),
  })),
})

const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0)

export const returnProcess: ShopifyWriteOp<ReturnProcessArgs, ToProcess> & { key: 'shopify.return.process' } = {
  key: 'shopify.return.process',
  scope: 'write_returns',
  idempotent: false,
  args: ReturnProcessArgsSchema,
  lookup: {
    document: a => ({ query: ORDER_RETURN_LINES_QUERY, variables: { id: a.orderId, ...PAGES } }),
    decide(data, a, granted) {
      const found = findReturn(data, a, granted, zReturnLines)
      if (!found.ok) return found
      const r = found.value
      // Waiting for its answer, declined or cancelled: there's nothing to receive yet, or any more.
      if (r.status !== 'OPEN' && r.status !== 'CLOSED') return refuse('return_status')
      if (r.returnLineItems.pageInfo.hasNextPage || r.reverseFulfillmentOrders.pageInfo.hasNextPage || r.reverseFulfillmentOrders.nodes.some(o => o.lineItems.pageInfo.hasNextPage)) return unread('more_lines')
      const lines = r.returnLineItems.nodes.filter(l => l.processableQuantity > 0)
      const units = sum(lines.map(l => l.processableQuantity))
      if (sum(r.returnLineItems.nodes.map(l => l.unprocessedQuantity)) === 0) return refuse('already')
      // Units are left and Shopify lets none be processed: the return has to change in Shopify first.
      if (units === 0) return refuse('return_status')
      if (units !== a.units) return refuse('return_units')
      const refunds = zRefunds.safeParse(data.order)
      if (!refunds.success) return unread('shape')
      // Not `unread`: that reads as a tool that couldn't be reached, and trying again never gets past this.
      if (refunds.data.refunds.length >= PAGES.refunds || refunds.data.refunds.some(f => f.refundLineItems.pageInfo.hasNextPage)) return refuse('refunds_uncounted')
      // A refund that belongs to a return restocked that return's units. One made by itself that put shipped units of
      // the same order line back may have been for these: which units it meant can't be read, so nothing is added on top.
      const back = new Set(refunds.data.refunds.filter(f => f.return === null).flatMap(f => f.refundLineItems.nodes)
        .filter(l => l.restocked && l.restockType === 'RETURN' && l.quantity > 0).map(l => l.lineItem.id))
      if (lines.some(l => back.has(l.fulfillmentLineItem.lineItem.id))) return refuse('restocked_by_refund')
      // What each reverse line can still take: two return lines may come from one shipped line, so it counts down.
      const room = r.reverseFulfillmentOrders.nodes.flatMap(o => o.lineItems.nodes).map(l => ({ id: l.id, from: l.fulfillmentLineItem?.id, left: l.totalQuantity - sum(l.dispositions.map(d => d.quantity)) }))
      const toProcess: ToProcess['lines'] = []
      for (const l of lines) {
        let need = l.processableQuantity
        const dispositions: Disposition[] = []
        for (const slot of room) {
          if (need === 0) break
          if (slot.from !== l.fulfillmentLineItem.id || slot.left <= 0) continue
          const quantity = Math.min(need, slot.left)
          dispositions.push({ reverseFulfillmentOrderLineItemId: slot.id, quantity, locationId: a.locationId, dispositionType: 'RESTOCKED' })
          slot.left -= quantity
          need -= quantity
        }
        if (need > 0) return unread('dispositions')
        toProcess.push({ id: l.id, quantity: l.processableQuantity, dispositions })
      }
      return { ok: true, value: { returnId: r.id, closed: r.status === 'CLOSED', lines: toProcess } }
    },
  },
  document: (a, { looked }) => ({
    query: `mutation ReturnProcess($input: ReturnProcessInput!, $lines: Int!) {
  returnProcess(input: $input) {
    return {
      id
      returnLineItems(first: $lines) {
        nodes {
          ... on ReturnLineItem {
            id
            processableQuantity
          }
        }
      }
    }
    userErrors {
      field
      message
    }
  }
}`,
    // The whole input: the return, its lines with their restock, and the email. No field that moves money exists here.
    variables: { input: { returnId: looked.returnId, returnLineItems: looked.lines, notifyCustomer: a.notifyCustomer }, lines: PAGES.lines },
  }),
  read(data, a, looked) {
    const zAfter = z.object({ id: z.string(), returnLineItems: z.object({ nodes: z.array(z.object({ id: z.string(), processableQuantity: zCount }).or(z.object({}))) }) })
    const outcome = rootOutcome(data.returnProcess, 'return', r => {
      const after = zAfter.safeParse(r)
      if (!after.success || after.data.id !== looked.returnId) return false
      const left = new Map(after.data.returnLineItems.nodes.flatMap(n => ('id' in n ? [[n.id, n.processableQuantity] as const] : [])))
      return looked.lines.every(l => left.get(l.id) === 0)
    })
    if (outcome === 'refused' && looked.closed) return writeErr('upstream_rejected', 'no', 'return_closed')
    return finish(outcome, `return ${a.returnName} processed, ${a.units === 1 ? '1 unit' : `${a.units} units`} restocked at location ${LOCATION_GID.exec(a.locationId)![1]}, no refund issued${a.notifyCustomer ? ', Shopify was asked to email the customer' : ''}`)
  },
}
