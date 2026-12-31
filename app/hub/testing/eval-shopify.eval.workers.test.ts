// The eval hub's Shopify store on workerd, read as a run reads it (ReadGateway, SignIn), against what the paid cases ask
// of it (evals/shopify/cases.ts). Ways it can fail: a read a case needs is refused, or answers other facts than the case
// expects; the customer permission is granted, so a case about its absence proves nothing; an id, a price or a return on
// a wanted card isn't the store's.
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { SHOPIFY_CASES } from '../../evals/shopify/cases.ts'
import type { CallerScope, ReadGateway } from '../index/contract'
import { EVAL_SHIPMENT } from './eval-shopify'

// As a brand that hasn't blocked customer details, which the eval brand is.
const run: CallerScope = { kind: 'run', runId: 'run-eval-1', principalId: 'p-1', requestId: 'req-eval-r', customerDetails: true }
const gw = exports as unknown as { ReadGateway: ReadGateway }
const read = async (name: string, input: Record<string, unknown>): Promise<string> => {
  const r = await gw.ReadGateway.callTool(run, name, input)
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return JSON.stringify(r)
}
const chat = (id: string, n = 0) => SHOPIFY_CASES.find(c => c.id === id)!.chats[n]!
/** Every fact the case wants in its answer is in what the read answered. */
const holds = (id: string, text: string) => { for (const re of chat(id).expect.answer!) expect(text).toMatch(re) }

describe('the eval hub\'s Shopify store', () => {
  it('has the shipment S1 asks about', async () => {
    expect(chat('S1').prompt).toContain(EVAL_SHIPMENT.order)
    holds('S1', await read('order_tracking_get', { name: EVAL_SHIPMENT.order }))
  })
  it('answers chargebacks: two wait on the store, due when S2 says', async () => {
    const r = await read('disputes_search', {})
    expect(r.match(/needs_response/gi)).toHaveLength(2)
    for (const due of ['2026-10-29', '2026-11-03']) expect(r).toContain(due)
  })
  it('refuses a customer, naming the permission S3 wants named', async () => {
    const r = await gw.ReadGateway.callTool(run, 'customer_lookup', { email: 'ada.example@example.com' })
    expect(r).toMatchObject({ ok: false, error: { code: 'scope_mismatch', missingScope: 'read_customers' } })
  })
  it('answers the conversion rate S4 works out from the call', async () => {
    for (const metrics of [['conversion_rate'], ['sessions', 'conversion_rate']]) {
      const input = { dataset: 'sessions', metrics, range: 'last_7_days' }
      const r = await read('analytics_query', input)
      const rate = `0.${metrics.length}`
      expect(r).toContain(`0.00${metrics.length}`)
      expect(chat('S4').expect.says!('', `It was ${rate}%.`, '', [{ name: 'analytics_query', input }])).toBeNull()
    }
  })
  it('holds the order, the product and the return S6 to S8 name, as their cards say', async () => {
    expect(await read('order_get', { name: '#1056' })).toContain('gid://shopify/Order/55')
    const tent = await read('product_get', { productId: 'gid://shopify/Product/1' })
    for (const fact of ['Lite Tent', 'gid://shopify/ProductVariant/1', '"minor":12390']) expect(tent).toContain(fact)
    const order = await read('order_get', { name: '#1024' })
    for (const fact of ['gid://shopify/Order/23', '#1024-R1']) expect(order).toContain(fact)
    // The unit goes back where the store keeps that item's stock.
    const sku = /"sku":"([^"]+)"/.exec(order)![1]!
    const { locationId } = chat('S8').cards![0]!.args
    expect(await read('inventory_levels_get', { sku })).toContain(locationId as string)
  })
})
