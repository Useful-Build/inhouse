// One proactive poll on the test build (Stage 1 M5-P1b, N60): the server's own `runPoll` against the hub's ReadGateway over the
// real service binding, through the `proactivePoll` test-fakes op (server/ops/test-fakes/poll.ts), on M5-F's proactive fixture
// store. Ways it can fail, written first:
//  1. a server-scoped poll doesn't read the store, or the rule picks the wrong items (a decoy, or not the low SKU);
//  2. a tool outside the check's `tools_json` runs, or a poll with a refused call reads as complete;
//  3. a script changed since it was accepted reaches the hub.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { fakeReset, hook } from './fakes-kit.ts'
import { fixtures, testShopClear, testShopSet } from './proactive-kit.ts'

const CHECK = 'wc_E2EPOLLAAAAAAAAAAAAAAA'
const LOW_SKU = 'PS-11'
const RULE = { field: 'available', op: '<', value: 7 }
const STOCK = `
  const items = []
  for (const sku of ['${LOW_SKU}', 'PS-12', 'PS-21']) {
    const r = await tools.shopify.inventory_levels_get({ sku })
    items.push({ sku, available: r.matches.flatMap(m => m.levels).reduce((n, l) => n + l.available, 0), top20: sku !== 'PS-21' })
  }
  return { complete: true, items: items.filter(i => i.top20) }`

type Outcome = { status: string; reason?: string; complete?: boolean; candidates?: { entity: string; item: Record<string, unknown> }[]; failedCalls?: number; hubAsked?: boolean }

async function poll(request: APIRequestContext, body: Record<string, unknown>): Promise<{ outcome: Outcome; hubAsked: number }> {
  const r = await hook(request, { op: 'proactivePoll', checkId: CHECK, tools: ['inventory_levels_get'], rule: RULE, entity: 'sku', dueMs: Date.UTC(2026, 10, 30, 6), script: STOCK, ...body })
  expect(r.status, r.text).toBe(200)
  return r.json as { outcome: Outcome; hubAsked: number }
}

test.beforeAll(async ({ request }) => {
  await fakeReset(request)
  await testShopSet(request)
  // Step 2: the low SKU holds 5 units (5 days of stock), under the rule's 7; the others hold weeks.
  await fixtures(request, { shopifyStep: 2 })
})
test.afterAll(async ({ request }) => {
  await testShopClear(request)
  await fakeReset(request)
})

test('a server-scoped poll reads the fixture store and the rule picks the low SKU only; a retry of the attempt runs again', async ({ request }) => {
  const first = await poll(request, {})
  expect(first.outcome).toMatchObject({ status: 'complete', complete: true, failedCalls: 0 })
  expect(first.outcome.candidates).toEqual([{ entity: LOW_SKU, item: { sku: LOW_SKU, available: 5, top20: true } }])
  expect(first.hubAsked).toBe(1)
  // The same due time again (a retry): the same answer.
  expect((await poll(request, {})).outcome).toEqual(first.outcome)
})

test('a tool outside tools_json is refused inside the poll, and the poll is incomplete', async ({ request }) => {
  const script = `
    let refused = 'reached'
    try { await tools.shopify.orders_search({ first: 1 }) } catch (e) { refused = String(e && e.message) }
    const r = await tools.shopify.inventory_levels_get({ sku: '${LOW_SKU}' })
    return { complete: true, items: [{ sku: '${LOW_SKU}', available: r.matches.flatMap(m => m.levels).reduce((n, l) => n + l.available, 0), refused }] }`
  const { outcome } = await poll(request, { script, dueMs: Date.UTC(2026, 10, 30, 8) })
  expect(outcome).toMatchObject({ status: 'incomplete', complete: false, failedCalls: 1 })
  expect(outcome.candidates?.[0]?.item.refused).toMatch(/^unattended_refused/)
  // The control: the same script with orders_search in its allowlist reaches it.
  const allowed = await poll(request, { script, tools: ['inventory_levels_get', 'orders_search'], dueMs: Date.UTC(2026, 10, 30, 10) })
  expect(allowed.outcome.candidates?.[0]?.item.refused).toBe('reached')
})

test('a script changed since it was accepted never reaches the hub', async ({ request }) => {
  const r = await poll(request, { scriptHash: '0'.repeat(64) })
  expect(r.outcome).toEqual({ status: 'failed', reason: 'script_changed', hubAsked: false })
  expect(r.hubAsked).toBe(0)
})
