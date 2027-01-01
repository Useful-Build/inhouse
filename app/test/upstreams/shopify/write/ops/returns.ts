// The fake's returns: the two lookups of an order's returns (their status, and their lines with what each reverse line
// can still take, beside the order's refunds and what each restocked) and the three mutations. As Shopify does, it answers only a request to a return that is REQUESTED,
// processes no more units than a line has left, wants a location for every restock, and closes a return once every unit
// is processed. Strict about the input: a field the hub is never meant to send (a refund, an exchange, a tip) is refused,
// so a test that passes proves none was sent. No npm packages (bundled into the hub's test build).
import type { FakeReturn, FakeShopifyWriteUpstream } from '../server.js'
import { obj, userError, type FakeWriteOp } from './types.js'

const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } })
const keys = (v: Record<string, unknown>) => Object.keys(v).sort().join()
const left = (l: FakeReturn['lines'][number]) => l.quantity - l.processed
/** The order line a return line's units came from. */
export const orderLineOf = (l: FakeReturn['lines'][number]) => l.item ?? l.fulfilled.replace('FulfillmentLineItem', 'LineItem')
/** The order as the returns lookups know it: one the store holds, with or without returns. */
const known = (fake: FakeShopifyWriteUpstream, id: unknown) => fake.orders.has(String(id)) || fake.returns.some(r => r.orderId === id)

export const fakeOrderReturns: FakeWriteOp<'shopify.order.returns'> = {
  key: 'shopify.order.returns',
  kind: 'query',
  name: 'OrderReturns',
  document: () => 'query OrderReturns($id: ID!, $returns: Int!) { order(id: $id) { id returns(first: $returns) { nodes { id name status } pageInfo { hasNextPage } } } }',
  root: 'order',
  cost: () => 25,
  needs: 'read_returns',
  run: (fake, v) => ({
    order: known(fake, v.id) ? { id: v.id, returns: page(fake.returns.filter(r => r.orderId === v.id).map(r => ({ id: r.id, name: r.name, status: r.status }))) } : null,
  }),
}

export const fakeOrderReturnLines: FakeWriteOp<'shopify.order.return_lines'> = {
  key: 'shopify.order.return_lines',
  kind: 'query',
  name: 'OrderReturnLines',
  document: () => `query OrderReturnLines($id: ID!, $returns: Int!, $lines: Int!, $reverse: Int!, $reverseLines: Int!, $refunds: Int!, $refundLines: Int!) {
    order(id: $id) {
      id
      refunds(first: $refunds) { return { id } refundLineItems(first: $refundLines) { nodes { quantity restocked restockType lineItem { id } } pageInfo { hasNextPage } } }
      returns(first: $returns) {
        nodes {
          id name status
          returnLineItems(first: $lines) { nodes { ... on ReturnLineItem { id processableQuantity unprocessedQuantity fulfillmentLineItem { id lineItem { id } } } } pageInfo { hasNextPage } }
          reverseFulfillmentOrders(first: $reverse) {
            nodes { lineItems(first: $reverseLines) { nodes { id totalQuantity fulfillmentLineItem { id } dispositions { quantity } } pageInfo { hasNextPage } } }
            pageInfo { hasNextPage }
          }
        }
        pageInfo { hasNextPage }
      }
    }
  }`,
  root: 'order',
  cost: () => 800,
  needs: 'read_returns',
  run: (fake, v) => ({
    order: known(fake, v.id) ? {
      id: v.id,
      refunds: fake.refunds.filter(f => f.orderId === v.id).slice(0, Number(v.refunds)).map(f => ({
        return: f.returnId !== undefined ? { id: f.returnId } : null,
        refundLineItems: page((f.restocked ?? []).map(l => ({ quantity: l.quantity, restocked: true, restockType: 'RETURN', lineItem: { id: l.lineItemId } }))),
      })),
      returns: page(fake.returns.filter(r => r.orderId === v.id).map(r => ({
        id: r.id, name: r.name, status: r.status,
        returnLineItems: page(r.lines.map(l => ({ id: l.id, processableQuantity: left(l), unprocessedQuantity: left(l), fulfillmentLineItem: { id: l.fulfilled, lineItem: { id: orderLineOf(l) } } }))),
        reverseFulfillmentOrders: page([{
          lineItems: page(r.lines.map(l => ({ id: l.reverseId, totalQuantity: l.quantity, fulfillmentLineItem: { id: l.fulfilled }, dispositions: l.disposed > 0 ? [{ quantity: l.disposed }] : [] }))),
        }]),
      }))),
    } : null,
  }),
}

export const fakeProcessedReturnLines: FakeWriteOp<'shopify.order.processed_return_lines'> = {
  key: 'shopify.order.processed_return_lines',
  kind: 'query',
  name: 'ProcessedReturnLines',
  document: () => `query ProcessedReturnLines($id: ID!, $returns: Int!, $lines: Int!) {
    order(id: $id) { returns(first: $returns) { nodes { returnLineItems(first: $lines) { nodes { ... on ReturnLineItem { processedQuantity fulfillmentLineItem { lineItem { id } } } } } } } }
  }`,
  root: 'order',
  cost: () => 250,
  needs: 'read_returns',
  run: (fake, v) => ({
    order: known(fake, v.id) ? { returns: { nodes: fake.returns.filter(r => r.orderId === v.id).map(r => ({
      returnLineItems: { nodes: r.lines.map(l => ({ processedQuantity: l.processed, fulfillmentLineItem: { lineItem: { id: orderLineOf(l) } } })) },
    })) } } : null,
  }),
}

/** An answer to a return request: only a REQUESTED return takes one (Shopify's INVALID_STATE otherwise). */
function requestOp<K extends string>(key: K, name: string, field: string, inputType: string, allowed: string, to: FakeReturn['status']): FakeWriteOp<K> {
  return {
    key,
    kind: 'mutation',
    name,
    document: () => `mutation ${name}($input: ${inputType}!) { ${field}(input: $input) { return { id status } userErrors { field message } } }`,
    root: field,
    cost: () => 10,
    needs: 'write_returns',
    run(fake, variables, refuse) {
      const refused = (path: string[], message: string) => ({ [field]: { return: null, userErrors: [userError(path, message)] } })
      if (refuse) return refused(['input'], `Refused by fake write upstream (${field})`)
      const input = obj(variables.input)
      if (!allowed.split('|').includes(keys(input)) || typeof input.notifyCustomer !== 'boolean') return refused(['input'], 'Not accepted by the fake')
      const r = fake.returns.find(x => x.id === input.id)
      if (!r) return refused(['input', 'id'], 'Return not found.')
      if (r.status !== 'REQUESTED') return refused(['input', 'id'], 'Return is not in a requested state.')
      if (input.declineNote === '') return refused(['input', 'declineNote'], "Decline note can't be blank")
      r.status = to
      r.answered = { emailed: input.notifyCustomer, ...(typeof input.declineReason === 'string' ? { reason: input.declineReason } : {}), ...(typeof input.declineNote === 'string' ? { note: input.declineNote } : {}) }
      return { [field]: { return: { id: r.id, status: r.status }, userErrors: [] } }
    },
  }
}

export const fakeReturnApprove = requestOp('shopify.return.approve', 'ReturnApprove', 'returnApproveRequest', 'ReturnApproveRequestInput', 'id,notifyCustomer', 'OPEN')
export const fakeReturnDecline = requestOp('shopify.return.decline', 'ReturnDecline', 'returnDeclineRequest', 'ReturnDeclineRequestInput', 'declineReason,id,notifyCustomer|declineNote,declineReason,id,notifyCustomer', 'DECLINED')

export const fakeReturnProcess: FakeWriteOp<'shopify.return.process'> = {
  key: 'shopify.return.process',
  kind: 'mutation',
  name: 'ReturnProcess',
  document: () => `mutation ReturnProcess($input: ReturnProcessInput!, $lines: Int!) {
    returnProcess(input: $input) { return { id returnLineItems(first: $lines) { nodes { ... on ReturnLineItem { id processableQuantity } } } } userErrors { field message } }
  }`,
  root: 'returnProcess',
  cost: () => 10,
  needs: 'write_returns',
  run(fake, variables, refuse) {
    const refused = (path: string[], message: string) => ({ returnProcess: { return: null, userErrors: [userError(path, message)] } })
    if (refuse) return refused(['input'], 'Refused by fake write upstream (returnProcess)')
    const input = obj(variables.input)
    // Exactly the return, its lines and the email: a refund, an exchange, duties, shipping or a tip is never taken.
    if (keys(input) !== 'notifyCustomer,returnId,returnLineItems' || typeof input.notifyCustomer !== 'boolean') return refused(['input'], 'Not accepted by the fake')
    const r = fake.returns.find(x => x.id === input.returnId)
    if (!r) return refused(['input', 'returnId'], 'Return not found.')
    if (r.status !== 'OPEN' && r.status !== 'CLOSED') return refused(['input'], 'Return is not in a processable state.')
    const asked = Array.isArray(input.returnLineItems) ? input.returnLineItems.map(obj) : []
    if (asked.length === 0) return refused(['input', 'returnLineItems'], 'Nothing to process')
    const plan: { line: FakeReturn['lines'][number]; quantity: number; location: string }[] = []
    for (const one of asked) {
      const line = r.lines.find(l => l.id === one.id)
      const quantity = Number(one.quantity)
      const dispositions = Array.isArray(one.dispositions) ? one.dispositions.map(obj) : []
      if (keys(one) !== 'dispositions,id,quantity' || !line || !Number.isInteger(quantity) || quantity < 1) return refused(['input', 'returnLineItems'], 'Return line item is not valid')
      if (quantity > left(line) || plan.some(p => p.line === line)) return refused(['input'], 'Return line item quantity cannot exceed the quantity left to process.')
      const ok = dispositions.length === 1 && dispositions.every(d => keys(d) === 'dispositionType,locationId,quantity,reverseFulfillmentOrderLineItemId'
        && d.reverseFulfillmentOrderLineItemId === line.reverseId && d.dispositionType === 'RESTOCKED' && d.quantity === quantity
        && quantity <= line.quantity - line.disposed && fake.locations.includes(String(d.locationId)))
      if (!ok) return refused(['input', 'returnLineItems', 'dispositions'], 'Disposition is not valid')
      plan.push({ line, quantity, location: String(dispositions[0]!.locationId) })
    }
    for (const p of plan) {
      p.line.processed += p.quantity
      p.line.disposed += p.quantity
      r.restocked.push({ line: p.line.id, location: p.location, units: p.quantity })
    }
    if (r.lines.every(l => left(l) === 0)) r.status = 'CLOSED'
    r.processEmailed = input.notifyCustomer
    return { returnProcess: { return: { id: r.id, returnLineItems: { nodes: r.lines.map(l => ({ id: l.id, processableQuantity: left(l) })) } }, userErrors: [] } }
  },
}
