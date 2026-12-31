// Hold an order and release our hold. Shopify holds fulfillment orders, not orders: it splits an order into one or more by
// who ships them, merchant-managed or third-party. Each write reads them first, then sends one mutation document with one
// aliased root field per fulfillment order (`p0`, `p1`, ...), and Shopify answers each.
//
// Holding: every open part that isn't on hold gets one hold of ours. Refused, `sent: 'no'`, when nothing is left to ship
// (`nothing_to_hold`), when every open part is on hold (`already_held`, or `held_elsewhere` when one of them has no hold
// of ours) or when Shopify offers no hold for the rest (`cannot_hold`, a part someone is already shipping). A hold on an
// order with a shipment behind it says part had shipped. A part held only by someone else makes our hold on the rest
// part of the order, never all of it. Releasing: only holds this app placed under our handle, always by
// their ids (without ids Shopify releases everyone's); `no_hold` when there are none and every part was seen.
//
// Part of an order never reads as done. Shopify silently leaves out the fulfillment orders the grant has no permission for
// (merchant-managed and third-party each have their own), so when one of the two is missing the units left to ship are
// counted against the units in the parts we can see. A grant with only the read of the other one also shows parts we may
// not write to, and nothing the write app may read says which: `Location.isFulfillmentService` needs `read_locations`,
// which it doesn't ask for. A write to one would be denied and cost the whole answer, and with it the ids of the holds
// placed beside it, so none is sent and the missing permission is named. A part left out, refused or not holdable makes
// the answer `sent: 'unknown'` with `part held` and the hold ids, and names the missing permission (shared/order-part.ts).
//
// Nobody is notified: `notifyMerchant` is false, and Shopify has no customer notice for a hold.
//
// Docs read 2026-12-22 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/fulfillmentOrderHold (either write permission; a part
//   already on hold takes another; `fulfillmentHold` is null when none was created)
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/fulfillmentOrderReleaseHold (`holdIds`)
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/Order (`fulfillments`, the order's shipments, read 2026-12-26)
// - https://shopify.dev/docs/api/admin-graphql/latest/input-objects/FulfillmentOrderHoldInput (`handle`, unique per app and part)
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/FulfillmentHold (`heldByRequestingApp`)
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/FulfillmentOrder ("API access scopes": "only receive a
//   subset"; `supportedActions`), .../enums/FulfillmentOrderStatus and .../objects/LineItem (`nonFulfillableQuantity`)
// - https://shopify.dev/docs/apps/build/inventory-management-apps/migrate-to-read-locations (read 2026-12-27: an inventory
//   scope reads a `Location`'s `id` only)
// - https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits (one query costs at most 1,000 points)
import { z } from 'zod'
import type { WriteResult } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { writeErr, type LookupDoc } from '../provider'
import { PART_ALREADY_SHIPPED, REF_MAX } from '../../../../../shared/order-part'
import { orderUnseen, rootOutcome, type LookupVerdict, type ShopifyWriteOp } from './types'

const ORDER_GID = /^gid:\/\/shopify\/Order\/([1-9]\d{0,19})$/
const PART_GID = /^gid:\/\/shopify\/FulfillmentOrder\/[1-9]\d{0,19}$/
const HOLD_GID = /^gid:\/\/shopify\/FulfillmentHold\/([1-9]\d{0,19})$/
/** The name every hold of ours has, so a second one on the same part is refused and a release finds only ours. */
export const HOLD_HANDLE = 'inhouse'

const HOLD_REASONS = {
  oversold: { reason: 'INVENTORY_OUT_OF_STOCK', reasonNotes: 'Held by Inhouse: oversold stock' },
  bad_batch: { reason: 'OTHER', reasonNotes: 'Held by Inhouse: bad batch' },
  fraud_warning: { reason: 'HIGH_RISK_OF_FRAUD', reasonNotes: 'Held by Inhouse: fraud warning' },
} as const

export const OrderHoldArgsSchema = z.strictObject({ orderId: z.string().regex(ORDER_GID), reason: z.enum(['oversold', 'bad_batch', 'fraud_warning']) })
export type OrderHoldArgs = z.infer<typeof OrderHoldArgsSchema>
export const OrderReleaseHoldArgsSchema = z.strictObject({ orderId: z.string().regex(ORDER_GID) })
export type OrderReleaseHoldArgs = z.infer<typeof OrderReleaseHoldArgsSchema>

/** Whichever covers a part's shipper is enough, so one of the two lets the write start. */
const SCOPE = { scope: 'write_merchant_managed_fulfillment_orders', orScope: 'write_third_party_fulfillment_orders' } as const

/** The page sizes keep the query near 700 points of Shopify's 1,000. `displayable` leaves out parts merged or moved away. */
const PAGES = { parts: 10, partLines: 50, orderLines: 100, shipments: 20, displayable: true } as const
export const ORDER_PARTS_QUERY = `query OrderFulfillmentParts($id: ID!, $parts: Int!, $partLines: Int!, $orderLines: Int!, $shipments: Int!, $displayable: Boolean!) {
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
        supportedActions {
          action
        }
        fulfillmentHolds {
          id
          handle
          heldByRequestingApp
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
  }
  shipments: order(id: $id) {
    fulfillments(first: $shipments) {
      status
    }
  }
}`

const zPage = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node), pageInfo: z.object({ hasNextPage: z.boolean() }) })
const zCount = z.number().int().min(0)
const zHold = z.object({ id: z.string().regex(HOLD_GID), handle: z.string().nullable(), heldByRequestingApp: z.boolean() })
const zPart = z.object({
  id: z.string().regex(PART_GID),
  status: z.string(),
  supportedActions: z.array(z.object({ action: z.string() })),
  fulfillmentHolds: z.array(zHold),
  lineItems: zPage(z.object({ remainingQuantity: zCount })),
})
const zOrder = z.object({
  id: z.string(),
  lineItems: zPage(z.object({ quantity: zCount, nonFulfillableQuantity: zCount, unfulfilledQuantity: zCount })),
  fulfillmentOrders: zPage(zPart),
})
const zShipments = z.object({ fulfillments: z.array(z.object({ status: z.string() })) })
type Order = z.infer<typeof zOrder>
type Part = z.infer<typeof zPart>

/** A part nothing more ships from: done, cancelled, or given up by its shipper (what it left moves to another part). */
const OVER: readonly string[] = ['CLOSED', 'CANCELLED', 'INCOMPLETE']

const refuse = (detail: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } })
const lacks = (scope: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('scope_mismatch', `missing ${scope}`), sent: 'no' } })
const unread = (step: 'shape' | 'more_parts'): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: lookupError('upstream_unavailable', step), sent: 'no' } })

const partsDoc = (a: { orderId: string }): LookupDoc => ({ query: ORDER_PARTS_QUERY, variables: { id: a.orderId, ...PAGES }, optionalRoot: 'shipments' })

/** The order with its open parts, or why nothing is sent. More parts than one page can't all be seen, so none is touched. */
function readOrder(data: Record<string, unknown>, orderId: string, granted: readonly string[]): LookupVerdict<{ order: Order; open: Part[] }> {
  if (data.order === null) return { ok: false, result: orderUnseen(granted, 'not_found') }
  const parsed = zOrder.safeParse(data.order)
  if (!parsed.success || parsed.data.id !== orderId) return unread('shape')
  if (parsed.data.fulfillmentOrders.pageInfo.hasNextPage) return unread('more_parts')
  return { ok: true, value: { order: parsed.data, open: parsed.data.fulfillmentOrders.nodes.filter(p => !OVER.includes(p.status)) } }
}

const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0)

/** The one of the two permissions the grant lacks, or null when it has both (with neither, the core asks nothing). */
const lacking = (granted: readonly string[]): string | null => [SCOPE.scope, SCOPE.orScope].find(s => !granted.includes(s)) ?? null

/** Whether part of the order has shipped. It only adds words to the answer, so when it can't be read it is left out. */
function hasShipped(data: Record<string, unknown>): boolean {
  const parsed = zShipments.safeParse(data.shipments)
  return parsed.success && parsed.data.fulfillments.some(f => f.status === 'SUCCESS')
}

/**
 * Whether the grant may write to every part it is shown. Without the missing permission's read, Shopify shows only parts
 * we may write to. With it, a part of either kind is shown and none can be told from the other.
 */
function writable(granted: readonly string[]): boolean {
  const missing = lacking(granted)
  return missing === null || !granted.includes(missing.replace(/^write_/, 'read_'))
}

/** The missing permission that hides a part still to ship, or null when every unit left is in a part we can see. */
function hiddenBehind(order: Order, open: readonly Part[], granted: readonly string[]): string | null {
  const missing = lacking(granted)
  if (missing === null) return null
  const left = sum(order.lineItems.nodes.map(l => Math.min(l.unfulfilledQuantity, Math.max(0, l.quantity - l.nonFulfillableQuantity))))
  const seen = sum(open.flatMap(p => p.lineItems.nodes.map(l => l.remainingQuantity)))
  // A list cut at its page can't be counted: a part may be hidden, so the person is told rather than not.
  const cut = order.lineItems.pageInfo.hasNextPage || open.some(p => p.lineItems.pageInfo.hasNextPage)
  return cut || left > seen ? missing : null
}

const number = (gid: string) => gid.slice(gid.lastIndexOf('/') + 1)
/** `words` with the holds after them: at most five by id, and fewer where the ref would otherwise be cut inside one. */
function recorded(words: string, ids: readonly string[]): string {
  const listed = (n: number) =>
    `${words} (${ids.length === 1 ? 'hold' : 'holds'} ${ids.slice(0, n).map(number).join(', ')}${ids.length > n ? ` and ${ids.length - n} more` : ''})`
  let n = Math.min(ids.length, 5)
  while (n > 1 && listed(n).length > REF_MAX) n -= 1
  return listed(n)
}

/** What the parts' answers add up to: all done, none sent, some (never done) or unclear. */
function added(p: { did: 'held' | 'released'; holds: readonly string[]; unclear: boolean; whole: boolean; others?: boolean; shipped?: boolean; missing: string | null; ref: string }): WriteResult {
  if (p.holds.length === 0) return p.unclear ? writeErr('upstream_unavailable', 'unknown') : writeErr('upstream_rejected', 'no')
  if (p.whole) return { ok: true, value: { ref: p.ref } }
  return writeErr('upstream_rejected', 'unknown', `part ${p.did}; holds ${p.holds.map(number).join(',')}${p.others ? '; others' : ''}${p.shipped ? '; shipped' : ''}${p.missing === null ? '' : `; missing ${p.missing}`}`)
}

/** One aliased root field per part, its id in `$id<n>`. */
const roots = (ids: readonly string[], field: (n: number) => string) => ids.map((_, n) => `  p${n}: ${field(n)}`).join('\n')

type ToHold = { ids: string[]; before: boolean; others: boolean; shipped: boolean; rest: boolean; missing: string | null }

export const orderHold: ShopifyWriteOp<OrderHoldArgs, ToHold> & { key: 'shopify.order.hold' } = {
  key: 'shopify.order.hold',
  ...SCOPE,
  idempotent: false,
  args: OrderHoldArgsSchema,
  lookup: {
    document: partsDoc,
    decide(data, a, granted) {
      const read = readOrder(data, a.orderId, granted)
      if (!read.ok) return read
      const { order, open } = read.value
      const free = open.filter(p => p.status !== 'ON_HOLD')
      const can = writable(granted)
      const missing = can || free.length === 0 ? hiddenBehind(order, open, granted) : lacking(granted)
      const ids = free.filter(p => can && p.supportedActions.some(s => s.action === 'HOLD')).map(p => p.id)
      // A part held only by someone else can ship when their hold ends, whatever ours do.
      const others = open.some(p => p.status === 'ON_HOLD' && oursOn(p).length === 0)
      const shipped = hasShipped(data)
      if (ids.length > 0) return { ok: true, value: { ids, before: free.length < open.length, others, shipped, rest: ids.length < free.length, missing } }
      if (missing !== null) return lacks(missing)
      return refuse(open.length === 0 ? 'nothing_to_hold' : free.length > 0 ? 'cannot_hold' : others ? 'held_elsewhere' : 'already_held')
    },
  },
  document: (a, { looked }) => ({
    query: `mutation OrderHold($hold: FulfillmentOrderHoldInput!, ${looked.ids.map((_, n) => `$id${n}: ID!`).join(', ')}) {
${roots(looked.ids, n => `fulfillmentOrderHold(id: $id${n}, fulfillmentHold: $hold) {
    fulfillmentHold {
      id
      heldByRequestingApp
    }
    userErrors {
      field
      message
    }
  }`)}
}`,
    variables: { hold: { ...HOLD_REASONS[a.reason], handle: HOLD_HANDLE, notifyMerchant: false }, ...Object.fromEntries(looked.ids.map((id, n) => [`id${n}`, id])) },
  }),
  read(data, a, looked) {
    const zPlaced = z.object({ id: z.string().regex(HOLD_GID), heldByRequestingApp: z.literal(true) })
    const outcomes = looked.ids.map((_, n) => rootOutcome(data[`p${n}`], 'fulfillmentHold', h => zPlaced.safeParse(h).success))
    const holds = looked.ids.flatMap((_, n) => (outcomes[n] === 'done' ? [zPlaced.parse((data[`p${n}`] as { fulfillmentHold: unknown }).fulfillmentHold).id] : []))
    return added({
      did: 'held', holds, unclear: outcomes.includes('unclear'), missing: looked.missing,
      whole: holds.length === looked.ids.length && !looked.rest && !looked.others && looked.missing === null,
      others: looked.others, shipped: looked.shipped,
      ref: recorded(`order ${number(a.orderId)} put on hold${looked.before ? ', part of it already was' : ''}${looked.shipped ? `, ${PART_ALREADY_SHIPPED}` : ''}`, holds),
    })
  },
}

/** The holds we placed on a part, by id. */
const oursOn = (p: Part): string[] => p.fulfillmentHolds.filter(h => h.heldByRequestingApp && h.handle === HOLD_HANDLE).map(h => h.id)

type ToRelease = { parts: { id: string; holds: string[] }[]; missing: string | null }

export const orderReleaseHold: ShopifyWriteOp<OrderReleaseHoldArgs, ToRelease> & { key: 'shopify.order.release_hold' } = {
  key: 'shopify.order.release_hold',
  ...SCOPE,
  idempotent: false,
  args: OrderReleaseHoldArgsSchema,
  lookup: {
    document: partsDoc,
    decide(data, a, granted) {
      const read = readOrder(data, a.orderId, granted)
      if (!read.ok) return read
      const { order, open } = read.value
      const held = open.filter(p => oursOn(p).length > 0)
      const can = writable(granted)
      const missing = can || held.length === 0 ? hiddenBehind(order, open, granted) : lacking(granted)
      const parts = can ? held.map(p => ({ id: p.id, holds: oursOn(p) })) : []
      if (parts.length > 0) return { ok: true, value: { parts, missing } }
      // A part we can't see or write to may still have our hold, so "no hold" would be a guess.
      return missing === null ? refuse('no_hold') : lacks(missing)
    },
  },
  document: (_a, { looked }) => ({
    query: `mutation OrderReleaseHold(${looked.parts.map((_, n) => `$id${n}: ID!, $holds${n}: [ID!]!`).join(', ')}) {
${roots(looked.parts.map(p => p.id), n => `fulfillmentOrderReleaseHold(id: $id${n}, holdIds: $holds${n}) {
    fulfillmentOrder {
      id
      fulfillmentHolds {
        id
      }
    }
    userErrors {
      field
      message
    }
  }`)}
}`,
    variables: Object.fromEntries(looked.parts.flatMap((p, n) => [[`id${n}`, p.id], [`holds${n}`, p.holds]])),
  }),
  read(data, a, looked) {
    const zLeft = z.object({ id: z.string(), fulfillmentHolds: z.array(z.object({ id: z.string() })) })
    const outcomes = looked.parts.map((p, n) => rootOutcome(data[`p${n}`], 'fulfillmentOrder', o => {
      const left = zLeft.safeParse(o)
      return left.success && left.data.id === p.id && !left.data.fulfillmentHolds.some(h => p.holds.includes(h.id))
    }))
    const released = looked.parts.filter((_, n) => outcomes[n] === 'done')
    const others = looked.parts.some((_, n) => outcomes[n] === 'done' && zLeft.parse((data[`p${n}`] as { fulfillmentOrder: unknown }).fulfillmentOrder).fulfillmentHolds.length > 0)
    const holds = released.flatMap(p => p.holds)
    return added({
      did: 'released', holds, unclear: outcomes.includes('unclear'), missing: looked.missing,
      whole: released.length === looked.parts.length && looked.missing === null,
      ref: recorded(`Inhouse hold released on order ${number(a.orderId)}${others ? ', another hold still stops it' : ''}`, holds),
    })
  },
}
