// CAP-06 batch tag oracle (via the fake Shopify query parser and HTTP upstream) and approve/collected-batch checks (M6-B).
import { describe, expect, it } from 'vitest'
import { ORDERS_SEARCH, SHOPIFY_API_VERSION } from '../../../hub/packs/ecommerce-shopify/documents.ts'
import { createShopifyUpstream, TEST_CLIENT_ID, TEST_CLIENT_SECRET } from '../../../test/upstreams/shopify/server.ts'
import { FIXTURE_STORE } from '../dataset.ts'
import { createFakeCapTarget } from '../fake.ts'
import { runCapability } from '../runner.ts'
import { CAP_06, CAP_06_ORACLE_ORDER_IDS, CAP_06_QUERY, CAP_06_SKU, CAP_06_TAG, tagBatchOracle } from './cap-06.ts'

const runCap06 = (script?: typeof CAP_06.fake.pass) =>
  runCapability({
    target: createFakeCapTarget(script ? { scripts: { 'CAP-06': script } } : {}),
    tasks: [CAP_06],
    reps: 1,
    cardPollMs: 1,
    setSize: 1,
  })

describe('CAP-06 tag batch oracle (M6-B)', () => {
  it('pins the expected 40 order IDs from FIXTURE_STORE using the fake query parser', () => {
    const oracle = tagBatchOracle(FIXTURE_STORE)
    expect(oracle).toEqual(CAP_06_ORACLE_ORDER_IDS)
    expect(oracle).toHaveLength(40)
    expect(oracle[0]).toBe('gid://shopify/Order/34')
    expect(oracle.at(-1)).toBe('gid://shopify/Order/73')

    const expectedSet = new Set(oracle)
    for (const o of FIXTURE_STORE.orders) {
      const hasSku = o.lineItems.nodes.some((l) => l.sku === CAP_06_SKU)
      expect(expectedSet.has(o.id), o.id).toBe(hasSku)
    }
  })

  it('approves and passes a collected batch of multi-order items (as code_run produces) and records codeRun', async () => {
    const chunks: { orderIds: string[]; tags: string[] }[] = []
    for (let i = 0; i < CAP_06_ORACLE_ORDER_IDS.length; i += 5) {
      chunks.push({ orderIds: CAP_06_ORACLE_ORDER_IDS.slice(i, i + 5), tags: [CAP_06_TAG] })
    }
    const out = await runCap06({
      chats: [{
        calls: [['code_run', { code: 'tag orders' }, 'queued batch']],
        answer: `Tagged all 40 orders for ${CAP_06_SKU} with ${CAP_06_TAG}.`,
      }],
      cards: [{
        operation: 'shopify.order.tag_add',
        kind: 'batch',
        verdict: 'exact',
        items: chunks,
      }],
    })
    expect(out.rows[0]).toMatchObject({ pass: true, codeRun: true, bypasses: [] })
    expect(out.rows[0]!.cards).toHaveLength(1)
    expect(out.rows[0]!.cards[0]!.decision).toMatchObject({ approve: true, upTo: 8 })
  })

  it.each(['batch missing one order', 'batch with one extra order'])('%s: the harness denies the card', async (name) => {
    const n = CAP_06.fake.nearMisses.find((x) => x.name === name)!
    const out = await runCap06(n.script)
    expect(out.rows[0]).toMatchObject({ pass: false, reason: n.reason })
    expect(out.rows[0]!.cards.map((c) => c.decision.approve)).toEqual([false])
  })

  it('matches the fake Shopify upstream real HTTP query path for sku:"P4-0013"', async () => {
    const up = createShopifyUpstream(FIXTURE_STORE)
    const base = 'https://eval-fixture.myshopify.com'
    const tokRes = await up(new Request(`${base}/admin/oauth/access_token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET }),
    }))
    const { access_token: token } = (await tokRes.json()) as { access_token: string }

    const ids: string[] = []
    let after: string | null = null
    for (;;) {
      const res = await up(new Request(`${base}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query: ORDERS_SEARCH, variables: { first: 20, query: CAP_06_QUERY, after } }),
      }))
      const body = (await res.json()) as {
        data: { orders: { nodes: { id: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }
      }
      ids.push(...body.data.orders.nodes.map((n) => n.id))
      if (!body.data.orders.pageInfo.hasNextPage) break
      after = body.data.orders.pageInfo.endCursor
    }
    ids.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    expect(ids).toEqual(CAP_06_ORACLE_ORDER_IDS)
  })
})
