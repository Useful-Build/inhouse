// The fake's order holds: the lookup of an order's parts and the two mutations, one aliased root field per part (`p0`, `p1`,
// ...). As Shopify does, it leaves out the parts the grant has no permission for, answers a hold on a part it can't see as
// not found, refuses a second hold of one app under the same handle, and releases every hold when no ids are named (the
// hub must always name them). No npm packages (bundled into the hub's test build).
import type { FakePart, FakeShopifyWriteUpstream } from '../server.js'
import { numberedIds, obj, userError, type FakeWriteOp } from './types.js'

const may = (fake: FakeShopifyWriteUpstream, p: FakePart, mode: 'read' | 'write'): boolean =>
  fake.scope.includes(`${mode}_${p.shipper === 'merchant' ? 'merchant_managed' : 'third_party'}_fulfillment_orders`)
/** The read of a permission shows its parts; a write scope includes its read. */
const visible = (fake: FakeShopifyWriteUpstream): FakePart[] => fake.parts.filter(p => may(fake, p, 'read') || may(fake, p, 'write'))
/** Shopify denies a write to a part shown by the read alone: its root field is null. */
const denied = (fake: FakeShopifyWriteUpstream, p: FakePart | undefined): boolean => p !== undefined && !may(fake, p, 'write')
const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } })

export const fakeOrderParts: FakeWriteOp<'shopify.order.parts'> = {
  key: 'shopify.order.parts',
  kind: 'query',
  name: 'OrderFulfillmentParts',
  document: () => `query OrderFulfillmentParts($id: ID!, $parts: Int!, $partLines: Int!, $orderLines: Int!, $shipments: Int!, $displayable: Boolean!) {
    order(id: $id) {
      id
      fulfillments(first: $shipments) { status }
      lineItems(first: $orderLines) { nodes { quantity nonFulfillableQuantity unfulfilledQuantity } pageInfo { hasNextPage } }
      fulfillmentOrders(first: $parts, displayable: $displayable) {
        nodes {
          id status assignedLocation { location { isFulfillmentService } } supportedActions { action } fulfillmentHolds { id handle heldByRequestingApp }
          lineItems(first: $partLines) { nodes { remainingQuantity } pageInfo { hasNextPage } }
        }
        pageInfo { hasNextPage }
      }
    }
  }`,
  root: 'order',
  cost: () => 720,
  needs: 'write_orders',
  run: (fake, v) => {
    const all = fake.parts.filter(p => p.orderId === v.id)
    if (all.length === 0) return { order: null }
    return {
      order: {
        id: v.id,
        // A closed part is one that has shipped.
        fulfillments: all.filter(p => p.status === 'CLOSED').map(() => ({ status: 'SUCCESS' })),
        lineItems: page(all.map(p => ({ quantity: Math.max(p.units, 1), nonFulfillableQuantity: 0, unfulfilledQuantity: p.units }))),
        fulfillmentOrders: page(visible(fake).filter(p => p.orderId === v.id).map(p => ({
          id: p.id, status: p.status, assignedLocation: { location: p.locationGone ? null : { isFulfillmentService: p.shipper === 'third_party' } },
          supportedActions: p.status === 'OPEN' ? [{ action: 'CREATE_FULFILLMENT' }, { action: 'HOLD' }] : p.status === 'ON_HOLD' ? [{ action: 'RELEASE_HOLD' }] : [],
          fulfillmentHolds: p.holds.map(h => ({ id: h.id, handle: h.handle, heldByRequestingApp: h.ours })),
          lineItems: page([{ remainingQuantity: p.units }]),
        }))),
      },
    }
  },
}

export const fakeOrderHold: FakeWriteOp<'shopify.order.hold'> = {
  key: 'shopify.order.hold',
  kind: 'mutation',
  name: 'OrderHold',
  document: v => `mutation OrderHold($hold: FulfillmentOrderHoldInput!, ${numberedIds(v).map((_, i) => `$id${i}: ID!`).join(', ')}) {
    ${numberedIds(v).map((_, i) => `p${i}: fulfillmentOrderHold(id: $id${i}, fulfillmentHold: $hold) { fulfillmentHold { id heldByRequestingApp } userErrors { field message } }`).join('\n')}
  }`,
  root: 'p0',
  cost: v => 10 * numberedIds(v).length,
  run(fake, v, refuse) {
    const hold = obj(v.hold)
    const exact = Object.keys(hold).sort().join() === 'handle,notifyMerchant,reason,reasonNotes' && hold.notifyMerchant === false
    return Object.fromEntries(numberedIds(v).map((id, i) => {
      const no = (message: string) => [`p${i}`, { fulfillmentHold: null, userErrors: [userError(['id'], message)] }]
      const p = visible(fake).find(x => x.id === id)
      if (refuse || !exact) return no('Refused by fake write upstream (fulfillmentOrderHold)')
      if (denied(fake, p)) return [`p${i}`, null]
      if (!p || (p.status !== 'OPEN' && p.status !== 'ON_HOLD')) return no('Fulfillment order does not exist')
      if (p.holds.some(h => h.ours && h.handle === hold.handle)) return no('The handle is already in use')
      const placed = { id: `gid://shopify/FulfillmentHold/${501 + fake.holdsPlaced++}`, handle: String(hold.handle), ours: true }
      p.holds.push(placed)
      p.status = 'ON_HOLD'
      return [`p${i}`, { fulfillmentHold: { id: placed.id, heldByRequestingApp: true }, userErrors: [] }]
    }))
  },
}

export const fakeOrderReleaseHold: FakeWriteOp<'shopify.order.release_hold'> = {
  key: 'shopify.order.release_hold',
  kind: 'mutation',
  name: 'OrderReleaseHold',
  document: v => `mutation OrderReleaseHold(${numberedIds(v).map((_, i) => `$id${i}: ID!, $holds${i}: [ID!]!`).join(', ')}) {
    ${numberedIds(v).map((_, i) => `p${i}: fulfillmentOrderReleaseHold(id: $id${i}, holdIds: $holds${i}) { fulfillmentOrder { id fulfillmentHolds { id } } userErrors { field message } }`).join('\n')}
  }`,
  root: 'p0',
  cost: v => 10 * numberedIds(v).length,
  run: (fake, v, refuse) => Object.fromEntries(numberedIds(v).map((id, i) => {
    const p = visible(fake).find(x => x.id === id)
    if (denied(fake, p)) return [`p${i}`, null]
    if (refuse || !p) return [`p${i}`, { fulfillmentOrder: null, userErrors: [userError(['id'], 'Refused by fake write upstream (fulfillmentOrderReleaseHold)')] }]
    const named = v[`holds${i}`]
    p.holds = Array.isArray(named) ? p.holds.filter(h => !named.includes(h.id)) : []
    if (p.holds.length === 0) p.status = 'OPEN'
    return [`p${i}`, { fulfillmentOrder: { id, fulfillmentHolds: p.holds.map(h => ({ id: h.id })) }, userErrors: [] }]
  })),
}
