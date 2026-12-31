import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, LIMITS, ORDER_HISTORY_SCOPE, ORDER_TRACKING_GET } from '../documents'
import { cap, capNullable, enumValue, fail, instant, nullableEnum, nullableInstant, runQuery, within, zId, type Cut } from '../shape'
import { bare, input, variablesFor } from './order-get'

const L = LIMITS.orderTracking

const parser = z.object({
  orders: z.object({
    nodes: z
      .array(
        z.object({
          id: zId,
          name: z.string(),
          cancelledAt: z.string().nullable(),
          displayFulfillmentStatus: z.string(),
          fulfillments: z.array(
            z.object({
              createdAt: z.string(),
              status: z.string(),
              displayStatus: z.string().nullable(),
              estimatedDeliveryAt: z.string().nullable(),
              trackingInfo: z.array(z.object({ company: z.string().nullable(), number: z.string().nullable(), url: z.string().nullable() })),
            }),
          ),
        }),
      )
      .max(L.first),
  }),
})
type Data = z.infer<typeof parser>

/** Whole, or null and marked: a tracking number or link that lost its end names another parcel or none. */
function whole(cut: Cut, s: string | null, maxBytes: number): string | null {
  const kept = capNullable(cut, s, maxBytes)
  return kept === s ? s : null
}

function map(d: Data, name: string) {
  const exact = d.orders.nodes.filter(o => bare(o.name) === bare(name))
  if (exact.length > 1) fail('two orders with one name')
  const o = exact[0]
  if (!o) return { order: null }
  const cut: Cut = { truncated: false }
  const shipments = within(o.fulfillments, L.shipments + 1)
  return {
    order: {
      id: o.id,
      name: cap(cut, o.name, CAPS.orderName),
      cancelled: o.cancelledAt !== null,
      fulfillmentStatus: enumValue(o.displayFulfillmentStatus),
      shipments: shipments.slice(0, L.shipments).map(f => {
        const tracking = within(f.trackingInfo, L.tracking + 1)
        return {
          shippedAt: instant(f.createdAt),
          status: enumValue(f.status),
          deliveryStatus: nullableEnum(f.displayStatus),
          expectedAt: nullableInstant(f.estimatedDeliveryAt),
          tracking: tracking.slice(0, L.tracking).map(t => ({
            carrier: capNullable(cut, t.company, CAPS.carrier),
            number: whole(cut, t.number, CAPS.trackingNumber),
            url: whole(cut, t.url, CAPS.trackingUrl),
          })),
          moreTracking: tracking.length > L.tracking,
        }
      }),
      moreShipments: shipments.length > L.shipments,
      truncated: cut.truncated,
    },
  }
}

/** `missing`: when a name finds no order. */
const describe = (missing: string): string =>
  'Track one order by its name as shown in results (for example #1001): its fulfillmentStatus and up to ' +
  `${L.shipments} shipments, each with shippedAt, status (SUCCESS is a live shipment; a CANCELLED one never arrives), deliveryStatus (such as IN_TRANSIT, ` +
  'OUT_FOR_DELIVERY or DELIVERED; FULFILLED or MARKED_AS_FULFILLED: marked shipped, with no news from the carrier), expectedAt (null when the carrier gave no date, so never guess one) and up to ' +
  `${L.tracking} tracking entries (carrier, number, url). A chat answer can't show the url, so give the carrier and number. No shipments: nothing has ` +
  'shipped. truncated: true means a number or url was too long to give and is null, or a name was cut. Returns order: null ' +
  `${missing} Customer names, emails, phones and addresses are never available.`

export const orderTrackingGet: ToolDef<z.infer<typeof input>> = {
  name: 'order_tracking_get',
  description: describe("when no order from the last 60 days has that name: an older order can't be read, so never say it doesn't exist."),
  withScope: { scope: ORDER_HISTORY_SCOPE, description: describe('when no order has that name.') },
  mode: 'read',
  input,
  run: (ctx, i) => runQuery(ctx, ORDER_TRACKING_GET, variablesFor(i), parser, d => map(d, i.name)),
}

export { parser as orderTrackingGetParser }
