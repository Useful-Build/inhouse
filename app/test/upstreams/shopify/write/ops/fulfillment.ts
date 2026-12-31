// The fake's shipping: the lookup of an order's parts and shipments, the lookup of its shipments alone, and the two
// mutations. As Shopify does, it leaves out the parts the grant has no permission for, answers a write to one it only
// shows as denied (its root field is null), fulfills only parts at one location that take a fulfillment, and replaces
// every tracking number of a shipment with the one sent. A part a fulfillment service ships offers a request until the
// service has accepted it. No npm packages (bundled into the hub's test build).
import type { FakePart, FakeShipment, FakeShopifyWriteUpstream } from '../server.js'
import { obj, userError, type FakeWriteOp } from './types.js'

const may = (fake: FakeShopifyWriteUpstream, p: FakePart, mode: 'read' | 'write'): boolean =>
  fake.scope.includes(`${mode}_${p.shipper === 'merchant' ? 'merchant_managed' : 'third_party'}_fulfillment_orders`)
const shown = (fake: FakeShopifyWriteUpstream, p: FakePart) => may(fake, p, 'read') || may(fake, p, 'write')
const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } })
const keys = (v: Record<string, unknown>) => Object.keys(v).sort().join()
const request = (p: FakePart) => (p.shipper === 'merchant' ? 'UNSUBMITTED' : p.request ?? 'UNSUBMITTED')
/** The fake's one place for a part with none of its own. */
export const FAKE_PART_LOCATION = 'gid://shopify/Location/601'

function actions(p: FakePart): string[] {
  if (p.status === 'ON_HOLD') return ['RELEASE_HOLD']
  if (p.status !== 'OPEN' && p.status !== 'IN_PROGRESS') return []
  if (p.shipper === 'merchant') return ['CREATE_FULFILLMENT', 'HOLD']
  return request(p) === 'ACCEPTED' ? ['CREATE_FULFILLMENT'] : ['REQUEST_FULFILLMENT', 'HOLD']
}

const tracking = (s: FakeShipment) => s.tracking.map(t => ({ company: t.company, number: t.number, url: t.url }))
/** The parts a shipment shipped, left out where the grant may not see them. */
const shipped = (fake: FakeShopifyWriteUpstream, s: FakeShipment) => ({ nodes: fake.parts.filter(p => s.parts.includes(p.id) && shown(fake, p)).map(p => ({ requestStatus: request(p) })) })

export const fakeOrderShipping: FakeWriteOp<'shopify.order.shipping'> = {
  key: 'shopify.order.shipping',
  kind: 'query',
  name: 'OrderShipping',
  document: () => `query OrderShipping($id: ID!, $parts: Int!, $partLines: Int!, $orderLines: Int!, $shipments: Int!, $shipmentParts: Int!, $displayable: Boolean!) {
    order(id: $id) {
      id
      lineItems(first: $orderLines) { nodes { quantity nonFulfillableQuantity unfulfilledQuantity } pageInfo { hasNextPage } }
      fulfillmentOrders(first: $parts, displayable: $displayable) {
        nodes {
          id status requestStatus supportedActions { action } assignedLocation { location { id } }
          lineItems(first: $partLines) { nodes { remainingQuantity } pageInfo { hasNextPage } }
        }
        pageInfo { hasNextPage }
      }
      fulfillments(first: $shipments) { status trackingInfo { company number url } fulfillmentOrders(first: $shipmentParts) { nodes { requestStatus } } }
    }
  }`,
  root: 'order',
  cost: () => 700,
  needs: 'write_orders',
  run: (fake, v) => {
    const all = fake.parts.filter(p => p.orderId === v.id)
    if (all.length === 0) return { order: null }
    return {
      order: {
        id: v.id,
        lineItems: page(all.map(p => ({ quantity: Math.max(p.units, 1), nonFulfillableQuantity: 0, unfulfilledQuantity: p.units }))),
        fulfillmentOrders: page(all.filter(p => shown(fake, p)).map(p => ({
          id: p.id, status: p.status, requestStatus: request(p),
          supportedActions: actions(p).map(action => ({ action })),
          assignedLocation: { location: { id: p.location ?? FAKE_PART_LOCATION } },
          lineItems: page([{ remainingQuantity: p.units }]),
        }))),
        fulfillments: fake.shipments.filter(s => s.orderId === v.id).map(s => ({ status: s.status, trackingInfo: tracking(s), fulfillmentOrders: shipped(fake, s) })),
      },
    }
  },
}

export const fakeOrderShipments: FakeWriteOp<'shopify.order.shipments'> = {
  key: 'shopify.order.shipments',
  kind: 'query',
  name: 'OrderShipments',
  document: () => `query OrderShipments($id: ID!, $shipments: Int!, $parts: Int!) {
    order(id: $id) { id fulfillments(first: $shipments) { id status trackingInfo { company number url } fulfillmentOrders(first: $parts) { nodes { requestStatus } } } }
  }`,
  root: 'order',
  cost: () => 250,
  needs: 'write_orders',
  run: (fake, v) => {
    if (!fake.parts.some(p => p.orderId === v.id)) return { order: null }
    return {
      order: {
        id: v.id,
        fulfillments: fake.shipments.filter(s => s.orderId === v.id).map(s => ({
          id: s.id, status: s.status, trackingInfo: tracking(s),
          fulfillmentOrders: shipped(fake, s),
        })),
      },
    }
  },
}

/** The tracking input as the fake takes it: a number, and a carrier and a link when sent. Null: not exactly that. */
function trackingOf(v: unknown): FakeShipment['tracking'][number] | null {
  const t = obj(v)
  const extra = Object.keys(t).filter(k => k !== 'number' && k !== 'company' && k !== 'url')
  if (extra.length > 0 || typeof t.number !== 'string' || t.number === '') return null
  return { number: t.number, company: typeof t.company === 'string' ? t.company : null, url: typeof t.url === 'string' ? t.url : null }
}

export const fakeFulfillmentCreate: FakeWriteOp<'shopify.fulfillment.create'> = {
  key: 'shopify.fulfillment.create',
  kind: 'mutation',
  name: 'FulfillmentCreate',
  document: () => 'mutation FulfillmentCreate($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id status } userErrors { field message } } }',
  root: 'fulfillmentCreate',
  cost: () => 10,
  run(fake, variables, refuse) {
    const refused = (message: string) => ({ fulfillmentCreate: { fulfillment: null, userErrors: [userError(['fulfillment'], message)] } })
    if (refuse) return refused('Refused by fake write upstream (fulfillmentCreate)')
    const input = obj(variables.fulfillment)
    const sent = input.trackingInfo === undefined ? [] : [trackingOf(input.trackingInfo)]
    if ((keys(input) !== 'lineItemsByFulfillmentOrder,notifyCustomer' && keys(input) !== 'lineItemsByFulfillmentOrder,notifyCustomer,trackingInfo') || typeof input.notifyCustomer !== 'boolean' || sent.includes(null)) return refused('Not accepted by the fake')
    const named = (Array.isArray(input.lineItemsByFulfillmentOrder) ? input.lineItemsByFulfillmentOrder : []).map(obj)
    if (named.length === 0 || named.some(n => keys(n) !== 'fulfillmentOrderId')) return refused('Not accepted by the fake')
    const parts = named.map(n => fake.parts.find(p => p.id === n.fulfillmentOrderId && shown(fake, p)))
    if (parts.some(p => p !== undefined && !may(fake, p, 'write'))) return { fulfillmentCreate: null }
    if (parts.some(p => p === undefined || !actions(p).includes('CREATE_FULFILLMENT'))) return refused('Fulfillment order is not in a fulfillable state.')
    const own = parts as FakePart[]
    if (new Set(own.map(p => p.orderId)).size > 1 || new Set(own.map(p => p.location ?? FAKE_PART_LOCATION)).size > 1) return refused('Fulfillment orders must belong to the same order and be assigned to the same location.')
    const made: FakeShipment = {
      id: `gid://shopify/Fulfillment/${4001 + fake.shipmentsMade++}`, orderId: own[0]!.orderId, parts: own.map(p => p.id), status: 'SUCCESS',
      tracking: sent as FakeShipment['tracking'], emailed: input.notifyCustomer,
    }
    for (const p of own) Object.assign(p, { status: 'CLOSED', units: 0 })
    fake.shipments.push(made)
    return { fulfillmentCreate: { fulfillment: { id: made.id, status: made.status }, userErrors: [] } }
  },
}

export const fakeTrackingUpdate: FakeWriteOp<'shopify.fulfillment.update_tracking'> = {
  key: 'shopify.fulfillment.update_tracking',
  kind: 'mutation',
  name: 'FulfillmentTrackingUpdate',
  document: () => `mutation FulfillmentTrackingUpdate($fulfillmentId: ID!, $trackingInfoInput: FulfillmentTrackingInput!, $notifyCustomer: Boolean) {
    fulfillmentTrackingInfoUpdate(fulfillmentId: $fulfillmentId, trackingInfoInput: $trackingInfoInput, notifyCustomer: $notifyCustomer) { fulfillment { id trackingInfo { number } } userErrors { field message } }
  }`,
  root: 'fulfillmentTrackingInfoUpdate',
  cost: () => 10,
  run(fake, variables, refuse) {
    const refused = (message: string) => ({ fulfillmentTrackingInfoUpdate: { fulfillment: null, userErrors: [userError(['fulfillmentId'], message)] } })
    if (refuse) return refused('Refused by fake write upstream (fulfillmentTrackingInfoUpdate)')
    const sent = trackingOf(variables.trackingInfoInput)
    if (sent === null || typeof variables.notifyCustomer !== 'boolean') return refused('Not accepted by the fake')
    const s = fake.shipments.find(x => x.id === variables.fulfillmentId)
    if (!s || s.status !== 'SUCCESS') return refused('Fulfillment does not exist.')
    if (fake.parts.some(p => s.parts.includes(p.id) && !may(fake, p, 'write'))) return { fulfillmentTrackingInfoUpdate: null }
    s.tracking = [sent]
    s.emailed = s.emailed || variables.notifyCustomer
    return { fulfillmentTrackingInfoUpdate: { fulfillment: { id: s.id, trackingInfo: s.tracking.map(t => ({ number: t.number })) }, userErrors: [] } }
  },
}
