// The Shopify store the eval hub reads: the recorded fixture, with what the paid cases of the newer read tools need
// (evals/shopify/cases.ts). Every other test hub keeps the fixture as recorded, so no E2E or hub test sees this one.
// - Chargebacks and store analytics are granted. The customer permission is left out on purpose: a case asks for a
//   customer while it's missing.
// - One order has a shipment with a tracking number, which the recording has none of.
// Rules: as ./index.ts, whose guarded branch is the only way in.
import { checkDataset } from '../../test/upstreams/shopify/dataset'
import { dataset as fixture } from '../../test/upstreams/shopify/recordings/fixture/dataset'
import { createShopifyUpstream } from '../../test/upstreams/shopify/server'
import { SHOPIFY_READ_SCOPES } from '../packs/ecommerce-shopify/documents'
import { DISPUTES_SCOPE, REPORTS_SCOPE } from '../packs/ecommerce-shopify/protected-documents'

/** The order with a shipment, as evals/shopify/cases.ts asks for it (a test holds the two together). */
export const EVAL_SHIPMENT = { order: '#1301', carrier: 'Parcel Co', number: 'PCL-4471-0093' } as const

export function createEvalShopify(): (req: Request) => Promise<Response> {
  const d = checkDataset(fixture)
  const orders = d.orders.map(o => (o.name !== EVAL_SHIPMENT.order ? o : {
    ...o,
    fulfillments: [{
      createdAt: '2026-11-16T09:00:00Z', status: 'SUCCESS', displayStatus: 'IN_TRANSIT', estimatedDeliveryAt: null,
      trackingInfo: [{ company: EVAL_SHIPMENT.carrier, number: EVAL_SHIPMENT.number }],
    }],
  }))
  return createShopifyUpstream({ ...d, orders }, { faults: ['unauthorized-once'], scope: [...SHOPIFY_READ_SCOPES, DISPUTES_SCOPE, REPORTS_SCOPE] })
}
