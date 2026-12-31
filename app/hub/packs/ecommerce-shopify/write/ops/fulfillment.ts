// An order marked shipped (one fulfillment) and a shipment's tracking added or replaced
// (`write_merchant_managed_fulfillment_orders`, an optional scope). Both are only for what the brand ships itself: what a
// fulfillment service ships is that service's to mark and track, so it gets a named refusal (`third_party_ships`), never
// a write Shopify would deny.
//
// Marking shipped reads the order's parts first (Shopify splits an order into fulfillment orders by who ships them) and
// sends one `fulfillmentCreate` for every part of ours Shopify lets be fulfilled, each in full. Refused, `sent: 'no'`:
// - a shipment already has the tracking number asked for, or nothing of ours is left to ship, something of ours has
//   shipped and no number was asked for (`already`); a send that came back unclear is settled by this same read on the
//   next try, never by sending again;
// - it has shipped and no shipment has the number asked for (`shipped_without_tracking`): the number goes on with the
//   tracking operation, and calling it done would lose it;
// - what's left is a fulfillment service's (`third_party_ships`): a part whose request went to one, or units left that
//   no part we're shown holds (Shopify leaves out the parts the grant has no permission for);
// - what's left can't be fulfilled now (`cannot_ship`: on hold, scheduled), or nothing was ever left (`nothing_to_ship`);
// - the parts sit at more than one location (`several_locations`): one fulfillment takes parts of one location only.
// A part of ours is one never requested of a service: `requestStatus` is UNSUBMITTED and no request is offered.
//
// Tracking is added to the one shipment that has none, or replaces a number the arguments name (`replaces`). Refused:
// the shipment meant already has exactly this tracking (`already`), the order has no shipment (`not_shipped`), the number to
// replace is on none (`tracking_not_found`), it isn't clear which shipment is meant, or the shipment holds several
// numbers that one new number would wipe (`which_tracking`), or the shipment is a fulfillment service's
// (`third_party_ships`).
//
// Shopify's shipping emails are sent only when the approved arguments ask (`notifyCustomer`); false is always sent,
// never left to a default. Each mutation answers with the fulfillment as it is after it, and that read-back is what
// counts as done: neither starts a job. Neither takes an idempotency key on 2026-10.
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/fulfillmentCreate (fulfillment orders "that share the
//   same Order and are assigned to the same Location"; any of the three fulfillment order write permissions) and
//   .../input-objects/FulfillmentInput (`notifyCustomer` defaults to false), .../input-objects/FulfillmentOrderLineItemsInput
//   (no line items: all of the part), .../input-objects/FulfillmentTrackingInput
// - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/fulfillmentTrackingInfoUpdate (a blank `notifyCustomer`
//   sends nothing)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/enums/FulfillmentOrderRequestStatus (UNSUBMITTED is "the only
//   valid request status for fulfillment orders that aren't assigned to a fulfillment service"),
//   .../enums/FulfillmentOrderAction (CREATE_FULFILLMENT, REQUEST_FULFILLMENT) and .../enums/FulfillmentStatus
// - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/FulfillmentOrder ("API access scopes") and
//   .../objects/Fulfillment (`trackingInfo`, `fulfillmentOrders`)
import { z } from 'zod'
import type { WriteResult } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { writeErr } from '../provider'
import { orderUnseen, rootOutcome, type LookupVerdict, type ShopifyWriteOp } from './types'

const ORDER_GID = /^gid:\/\/shopify\/Order\/([1-9]\d{0,19})$/
const PART_GID = /^gid:\/\/shopify\/FulfillmentOrder\/[1-9]\d{0,19}$/
const FULFILLMENT_GID = /^gid:\/\/shopify\/Fulfillment\/([1-9]\d{0,19})$/
const LOCATION_GID = /^gid:\/\/shopify\/Location\/[1-9]\d{0,19}$/
const SCOPE = 'write_merchant_managed_fulfillment_orders'

/** One line of plain characters with no space at either end. */
const line = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).refine(s => s === s.trim(), 'No surrounding space')
/**
 * A new number is letters, digits and hyphens only, so Shopify stores it as sent and the read-back can compare it. The
 * link is https, since the customer follows it.
 */
const TrackingSchema = z.strictObject({
  number: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/),
  company: line(100).optional(),
  url: z.string().max(500).regex(/^https:\/\/[^\s\p{Cc}\p{Cf}]+$/u).refine(u => URL.canParse(u), 'Not a link').optional(),
})
type Tracking = z.infer<typeof TrackingSchema>

export const FulfillmentCreateArgsSchema = z.strictObject({ orderId: z.string().regex(ORDER_GID), tracking: TrackingSchema.optional(), notifyCustomer: z.boolean().default(false) })
export type FulfillmentCreateArgs = z.infer<typeof FulfillmentCreateArgsSchema>
/** `replaces`: the number on the shipment now, as Shopify shows it. Absent: the shipment has none yet. */
export const TrackingUpdateArgsSchema = z.strictObject({ orderId: z.string().regex(ORDER_GID), tracking: TrackingSchema, replaces: line(100).optional(), notifyCustomer: z.boolean().default(false) })
export type TrackingUpdateArgs = z.infer<typeof TrackingUpdateArgsSchema>

const refuse = (detail: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } })
const unread = (step: 'shape' | 'more_parts' | 'more_shipments'): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: lookupError('upstream_unavailable', step), sent: 'no' } })
const finish = (outcome: ReturnType<typeof rootOutcome>, ref: string): WriteResult =>
  outcome === 'done' ? { ok: true, value: { ref } } : outcome === 'refused' ? writeErr('upstream_rejected', 'no') : writeErr('upstream_unavailable', 'unknown')

const zPage = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node), pageInfo: z.object({ hasNextPage: z.boolean() }) })
const zCount = z.number().int().min(0)
const zTracking = z.object({ company: z.string().nullable(), number: z.string().nullable(), url: z.string().nullable() })
type Shown = z.infer<typeof zTracking>

/** Whether a shipment's tracking entry is what was asked for: the number, and the carrier and link where one was given. */
const sameTracking = (t: Shown, asked: Tracking): boolean =>
  t.number === asked.number && (asked.company === undefined || t.company === asked.company) && (asked.url === undefined || t.url === asked.url)
const trackingInput = (t: Tracking) => ({ number: t.number, ...(t.company !== undefined ? { company: t.company } : {}), ...(t.url !== undefined ? { url: t.url } : {}) })
const trackingWords = (t: Tracking) => `${t.number}${t.company !== undefined ? ` (${t.company})` : ''}`
const emailed = (a: { notifyCustomer: boolean }) => (a.notifyCustomer ? ', Shopify was asked to email the customer' : '')
const number = (gid: string) => gid.slice(gid.lastIndexOf('/') + 1)

/** The page sizes keep the query near 700 points of Shopify's 1,000 for one query. `displayable` leaves out parts merged or moved away. */
const PAGES = { parts: 10, partLines: 40, orderLines: 100, shipments: 20, shipmentParts: 5, displayable: true } as const
export const ORDER_SHIPPING_QUERY = `query OrderShipping($id: ID!, $parts: Int!, $partLines: Int!, $orderLines: Int!, $shipments: Int!, $shipmentParts: Int!, $displayable: Boolean!) {
  order(id: $id) {
    id
    lineItems(first: $orderLines) {
      nodes {
        quantity
        nonFulfillableQuantity
        unfulfilledQuantity
      }
      pageInfo {
        hasNextPage
      }
    }
    fulfillmentOrders(first: $parts, displayable: $displayable) {
      nodes {
        id
        status
        requestStatus
        supportedActions {
          action
        }
        assignedLocation {
          location {
            id
          }
        }
        lineItems(first: $partLines) {
          nodes {
            remainingQuantity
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
    fulfillments(first: $shipments) {
      status
      trackingInfo {
        company
        number
        url
      }
      fulfillmentOrders(first: $shipmentParts) {
        nodes {
          requestStatus
        }
      }
    }
  }
}`

const zPart = z.object({
  id: z.string().regex(PART_GID),
  status: z.string(),
  requestStatus: z.string(),
  supportedActions: z.array(z.object({ action: z.string() })),
  // An inventory permission reads a location's id and nothing more of it, which is all that's asked.
  assignedLocation: z.object({ location: z.object({ id: z.string().regex(LOCATION_GID) }).nullable() }),
  lineItems: zPage(z.object({ remainingQuantity: zCount })),
})
/** The parts a shipment shipped, as far as we are shown them: none shown, or one requested of a fulfillment service, and the shipment is that service's. */
const zShipmentParts = z.object({ nodes: z.array(z.object({ requestStatus: z.string() })) })
const shippedByUs = (f: { fulfillmentOrders: z.infer<typeof zShipmentParts> }) => f.fulfillmentOrders.nodes.length > 0 && f.fulfillmentOrders.nodes.every(p => p.requestStatus === 'UNSUBMITTED')
const zShipping = z.object({
  id: z.string(),
  lineItems: zPage(z.object({ quantity: zCount, nonFulfillableQuantity: zCount, unfulfilledQuantity: zCount })),
  fulfillmentOrders: zPage(zPart),
  fulfillments: z.array(z.object({ status: z.string(), trackingInfo: z.array(zTracking), fulfillmentOrders: zShipmentParts })),
})
type Part = z.infer<typeof zPart>

/** A part nothing more ships from: done, cancelled, or given up by its shipper (what it left moves to another part). */
const OVER: readonly string[] = ['CLOSED', 'CANCELLED', 'INCOMPLETE']
const can = (p: Part, action: string) => p.supportedActions.some(s => s.action === action)
/** A part the brand ships itself: never requested of a fulfillment service, and no request is offered for it. */
const ours = (p: Part) => p.requestStatus === 'UNSUBMITTED' && !can(p, 'REQUEST_FULFILLMENT')
const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0)

/** `rest`: something of the order is still to ship after this, held, scheduled or a fulfillment service's. */
type ToShip = { parts: string[]; rest: boolean }

export const fulfillmentCreate: ShopifyWriteOp<FulfillmentCreateArgs, ToShip> & { key: 'shopify.fulfillment.create' } = {
  key: 'shopify.fulfillment.create',
  scope: SCOPE,
  idempotent: false,
  args: FulfillmentCreateArgsSchema,
  lookup: {
    document: a => ({ query: ORDER_SHIPPING_QUERY, variables: { id: a.orderId, ...PAGES } }),
    decide(data, a, granted) {
      if (data.order === null) return { ok: false, result: orderUnseen(granted, 'not_found') }
      const parsed = zShipping.safeParse(data.order)
      if (!parsed.success || parsed.data.id !== a.orderId) return unread('shape')
      const order = parsed.data
      if (order.fulfillmentOrders.pageInfo.hasNextPage) return unread('more_parts')
      const shipped = order.fulfillments.filter(f => f.status === 'SUCCESS')
      const asked = a.tracking
      if (asked !== undefined && shipped.some(f => f.trackingInfo.some(t => t.number === asked.number))) return refuse('already')
      const open = order.fulfillmentOrders.nodes.filter(p => !OVER.includes(p.status))
      const ready = open.filter(p => ours(p) && can(p, 'CREATE_FULFILLMENT'))
      // Units left that no shown part holds are in a part the grant may not see: a fulfillment service's. A list cut at
      // its page can't be counted, so nothing is said from it.
      const cut = order.lineItems.pageInfo.hasNextPage || open.some(p => p.lineItems.pageInfo.hasNextPage)
      const left = sum(order.lineItems.nodes.map(l => Math.min(l.unfulfilledQuantity, Math.max(0, l.quantity - l.nonFulfillableQuantity))))
      const hidden = !cut && left > sum(open.flatMap(p => p.lineItems.nodes.map(l => l.remainingQuantity)))
      const theirs = hidden || open.some(p => !ours(p))
      // Shipped, and no shipment has the number asked for (one that had it was `already` above): saying it's done would
      // drop the number and its email, so it gets its own answer.
      const was = asked !== undefined ? 'shipped_without_tracking' : 'already'
      if (ready.length === 0) {
        if (open.some(ours)) return refuse('cannot_ship')
        // Ours has shipped and only a service's part is left: that is what a lost answer's next try finds, so it comes first.
        if (shipped.some(shippedByUs)) return refuse(was)
        if (theirs) return refuse('third_party_ships')
        return refuse(shipped.length > 0 ? was : 'nothing_to_ship')
      }
      const places = new Set(ready.map(p => p.assignedLocation.location?.id ?? null))
      if (places.size > 1 || (ready.length > 1 && places.has(null))) return refuse('several_locations')
      return { ok: true, value: { parts: ready.map(p => p.id), rest: theirs || ready.length < open.length } }
    },
  },
  document: (a, { looked }) => ({
    query: `mutation FulfillmentCreate($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment {
      id
      status
    }
    userErrors {
      field
      message
    }
  }
}`,
    variables: {
      fulfillment: {
        lineItemsByFulfillmentOrder: looked.parts.map(id => ({ fulfillmentOrderId: id })),
        notifyCustomer: a.notifyCustomer,
        ...(a.tracking !== undefined ? { trackingInfo: trackingInput(a.tracking) } : {}),
      },
    },
  }),
  read(data, a, looked) {
    const zMade = z.object({ id: z.string().regex(FULFILLMENT_GID), status: z.literal('SUCCESS') })
    const outcome = rootOutcome(data.fulfillmentCreate, 'fulfillment', f => zMade.safeParse(f).success)
    const made = outcome === 'done' ? number(zMade.parse((data.fulfillmentCreate as { fulfillment: unknown }).fulfillment).id) : ''
    return finish(outcome, `order ${ORDER_GID.exec(a.orderId)![1]} marked shipped (fulfillment ${made})${a.tracking !== undefined ? `, tracking ${trackingWords(a.tracking)}` : ', no tracking'}${looked.rest ? ', part of the order is still to ship' : ''}${emailed(a)}`.slice(0, 500))
  },
}

/** A list with no page info: one that comes back full may have been cut. */
const SHIPMENTS = { shipments: 20, parts: 5 } as const
export const ORDER_SHIPMENTS_QUERY = `query OrderShipments($id: ID!, $shipments: Int!, $parts: Int!) {
  order(id: $id) {
    id
    fulfillments(first: $shipments) {
      id
      status
      trackingInfo {
        company
        number
        url
      }
      fulfillmentOrders(first: $parts) {
        nodes {
          requestStatus
        }
      }
    }
  }
}`

const zShipment = z.object({
  id: z.string().regex(FULFILLMENT_GID),
  status: z.string(),
  trackingInfo: z.array(zTracking),
  fulfillmentOrders: zShipmentParts,
})
type Shipment = z.infer<typeof zShipment>
const numbers = (f: Shipment) => f.trackingInfo.filter(t => t.number !== null && t.number !== '')

export const trackingUpdate: ShopifyWriteOp<TrackingUpdateArgs, { fulfillmentId: string }> & { key: 'shopify.fulfillment.update_tracking' } = {
  key: 'shopify.fulfillment.update_tracking',
  scope: SCOPE,
  idempotent: false,
  args: TrackingUpdateArgsSchema,
  lookup: {
    document: a => ({ query: ORDER_SHIPMENTS_QUERY, variables: { id: a.orderId, ...SHIPMENTS } }),
    decide(data, a, granted) {
      if (data.order === null) return { ok: false, result: orderUnseen(granted, 'not_found') }
      const parsed = z.object({ id: z.string(), fulfillments: z.array(zShipment) }).safeParse(data.order)
      if (!parsed.success || parsed.data.id !== a.orderId) return unread('shape')
      if (parsed.data.fulfillments.length >= SHIPMENTS.shipments) return unread('more_shipments')
      const shipped = parsed.data.fulfillments.filter(f => f.status === 'SUCCESS')
      if (shipped.length === 0) return refuse('not_shipped')
      const has = (f: Shipment) => f.trackingInfo.some(t => sameTracking(t, a.tracking))
      const holding = (n: string) => shipped.filter(f => f.trackingInfo.some(t => t.number === n))
      // The new number already on a shipment with another carrier or link: that shipment's details are what's being fixed.
      const fits = a.replaces !== undefined ? holding(a.replaces) : holding(a.tracking.number).length > 0 ? holding(a.tracking.number) : shipped.filter(f => numbers(f).length === 0)
      if (fits.length === 0) {
        // The number to replace is on no shipment and the new one is: what a send whose answer was lost leaves behind.
        if (a.replaces !== undefined && shipped.some(has)) return refuse('already')
        return refuse(a.replaces !== undefined ? 'tracking_not_found' : 'which_tracking')
      }
      if (fits.length > 1) return refuse('which_tracking')
      const target = fits[0]!
      // Only the shipment meant counts: the same number on another one leaves this one as wrong as it was.
      if (has(target)) return refuse('already')
      // One new number replaces every number the shipment has, so a shipment of several packages isn't touched.
      if (numbers(target).length > 1) return refuse('which_tracking')
      if (!shippedByUs(target)) return refuse('third_party_ships')
      return { ok: true, value: { fulfillmentId: target.id } }
    },
  },
  document: (a, { looked }) => ({
    query: `mutation FulfillmentTrackingUpdate($fulfillmentId: ID!, $trackingInfoInput: FulfillmentTrackingInput!, $notifyCustomer: Boolean) {
  fulfillmentTrackingInfoUpdate(fulfillmentId: $fulfillmentId, trackingInfoInput: $trackingInfoInput, notifyCustomer: $notifyCustomer) {
    fulfillment {
      id
      trackingInfo {
        number
      }
    }
    userErrors {
      field
      message
    }
  }
}`,
    variables: { fulfillmentId: looked.fulfillmentId, trackingInfoInput: trackingInput(a.tracking), notifyCustomer: a.notifyCustomer },
  }),
  read(data, a, looked) {
    const zAfter = z.object({ id: z.string(), trackingInfo: z.array(z.object({ number: z.string().nullable() })) })
    const outcome = rootOutcome(data.fulfillmentTrackingInfoUpdate, 'fulfillment', f => {
      const after = zAfter.safeParse(f)
      return after.success && after.data.id === looked.fulfillmentId && after.data.trackingInfo.some(t => t.number === a.tracking.number)
    })
    return finish(outcome, `order ${ORDER_GID.exec(a.orderId)![1]} tracking set to ${trackingWords(a.tracking)} (fulfillment ${number(looked.fulfillmentId)})${a.replaces !== undefined ? `, was ${a.replaces}` : ''}${emailed(a)}`.slice(0, 500))
  },
}
