import { z } from 'zod'
import { err } from '../../../index/errors'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, ORDER_HISTORY_SCOPE } from '../documents'
import { CUSTOMERS_SCOPE, permissionMissing, PROTECTED_CAPS, PROTECTED_LIMITS } from '../protected-documents'
import { CUSTOMER_EMAIL, ORDER_NAME } from '../scope/protected-reads'
import { cap, capNullable, enumValue, fail, instant, money, nullableEnum, runProtected, within, zCount, zHasNext, zId, zMoneyBag, type Cut } from '../shape'

const L = PROTECTED_LIMITS.customer

// One of the two, never both: checked in `run`, since a JSON Schema the agent reads can't say "exactly one" plainly.
const input = z.strictObject({
  email: z.string().max(PROTECTED_CAPS.email).regex(CUSTOMER_EMAIL).optional().describe("The customer's email address, exactly as they wrote it."),
  orderName: z.string().regex(ORDER_NAME).optional().describe('An order name as shown in results, for example #1001: looks up the customer who placed it.'),
})
type Input = z.infer<typeof input>

// Shopify's docs send an UnsignedInt64 as a string; a plain count reads the same. More orders from one customer than
// nine digits hold isn't real data.
const zOrderCount = z.union([z.string().regex(/^\d{1,9}$/), zCount])

const zCustomer = z.object({
  id: zId,
  displayName: z.string(),
  defaultEmailAddress: z.object({ emailAddress: z.string() }).nullable(),
  numberOfOrders: zOrderCount,
  amountSpent: z.object({ amount: z.string(), currencyCode: z.string() }),
  createdAt: z.string(),
  orders: z.object({
    nodes: z.array(
      z.object({
        name: z.string(),
        processedAt: z.string(),
        cancelledAt: z.string().nullable(),
        displayFinancialStatus: z.string().nullable(),
        displayFulfillmentStatus: z.string(),
        currentTotalPriceSet: zMoneyBag,
      }),
    ),
    pageInfo: zHasNext,
  }),
})
type Customer = z.infer<typeof zCustomer>

const byEmailParser = z.object({ customers: z.object({ nodes: z.array(zCustomer) }) })
const byOrderParser = z.object({ orders: z.object({ nodes: z.array(z.object({ name: z.string(), customer: zCustomer.nullable() })) }) })

function mapCustomer(c: Customer) {
  const cut: Cut = { truncated: false }
  const orders = Number(c.numberOfOrders)
  return {
    id: c.id,
    name: cap(cut, c.displayName, PROTECTED_CAPS.customerName),
    email: capNullable(cut, c.defaultEmailAddress?.emailAddress ?? null, PROTECTED_CAPS.email),
    orders,
    repeatBuyer: orders > 1,
    spent: money(c.amountSpent.amount, c.amountSpent.currencyCode),
    customerSince: instant(c.createdAt),
    recentOrders: within(c.orders.nodes, L.orders).map(o => ({
      name: cap(cut, o.name, CAPS.orderName),
      processedAt: instant(o.processedAt),
      cancelled: o.cancelledAt !== null && instant(o.cancelledAt) !== null,
      financialStatus: nullableEnum(o.displayFinancialStatus),
      fulfillmentStatus: enumValue(o.displayFulfillmentStatus),
      total: money(o.currentTotalPriceSet.shopMoney.amount, o.currentTotalPriceSet.shopMoney.currencyCode),
    })),
    moreOrders: c.orders.pageInfo.hasNextPage,
    truncated: cut.truncated,
  }
}

const bare = (name: string) => (name.startsWith('#') ? name.slice(1) : name)

/** The customer with exactly that address. Shopify's search can answer a near match; only the exact one is theirs. */
function mapByEmail(d: z.infer<typeof byEmailParser>, email: string) {
  const exact = within(d.customers.nodes, L.found).filter(c => c.defaultEmailAddress?.emailAddress.toLowerCase() === email.toLowerCase())
  if (exact.length > 1) fail('two customers with one email')
  const c = exact[0]
  return c ? { customer: mapCustomer(c) } : { customer: null, why: 'no_customer_with_email' }
}

function mapByOrder(d: z.infer<typeof byOrderParser>, orderName: string) {
  const exact = within(d.orders.nodes, L.found).filter(o => bare(o.name) === bare(orderName))
  if (exact.length > 1) fail('two orders with one name')
  const o = exact[0]
  if (!o) return { customer: null, why: 'order_not_found' }
  return o.customer === null ? { customer: null, why: 'order_has_no_customer' } : { customer: mapCustomer(o.customer) }
}

/** `window`: what a store that reads only its last 60 days of orders must be told about a null and the latest orders. */
const describe = (window: string): string =>
  'Look up one customer, by their email or by the name of an order they placed (give exactly one): id, name, email, orders (how many they have placed in all), ' +
  `repeatBuyer (true: more than one order), spent (their total across all orders), customerSince, and their latest orders, up to ${L.orders} (name, processedAt, cancelled, statuses, total). ` +
  `Returns customer: null with why: no_customer_with_email, order_not_found or order_has_no_customer. ${window}` +
  "Use it only when the person asks about a specific customer. A customer's name and email are personal data: use them to answer the person in this chat and nowhere else. " +
  'Never put them in a saved memory, a Slack post, a routine, a file or a web search. Phones, addresses and notes are never available.'

export const customerLookup: ToolDef<Input> = {
  name: 'customer_lookup',
  description: describe("Only orders from the last 60 days can be read: an older order is not found and is left out of the latest orders, so never say it doesn't exist. "),
  withScope: { scope: ORDER_HISTORY_SCOPE, description: describe('') },
  needsScope: {
    scope: CUSTOMERS_SCOPE,
    description: `Look up one customer, by their email or by the name of an order they placed: their name, email, how many orders, what they spent and their latest orders. ${permissionMissing(CUSTOMERS_SCOPE)}`,
  },
  customerDetails: true,
  mode: 'read',
  input,
  run: async (ctx, i) => {
    if (i.email !== undefined && i.orderName === undefined) return runProtected(ctx, 'CustomerByEmail', { email: i.email }, byEmailParser, d => mapByEmail(d, i.email!))
    if (i.orderName !== undefined && i.email === undefined) return runProtected(ctx, 'CustomerByOrder', { orderName: i.orderName }, byOrderParser, d => mapByOrder(d, i.orderName!))
    return err('invalid_args')
  },
}

export const customerByEmailParser = byEmailParser
export const customerByOrderParser = byOrderParser
