// The hub test-fakes hook's `ext` op and M5-F's `proactive` op through ConnectGateway.testFakes on workerd with the test
// config (the node file proactive-fixtures.test.ts has the fixtures themselves). Ways it can fail, written down first:
//  1. `ext` runs for a run scope or an unknown name, or accepts args its op's schema refuses, or applies part of them;
//  2. the hook's own `reset` leaves the fixture's step, channels or seeded orders behind;
//  3. `ext` changes what `state` answers (every existing spec reads it);
//  4. a step set through the hook doesn't reach the store the hub's own upstream seam serves.
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, ConnectGateway } from '../index/contract'
import { EXTRA_SLACK_CHANNELS } from '../../test/upstreams/mcp/server'
import { LOW_SKU, orderGid, PROACTIVE_SHOP_HOST } from '../../test/upstreams/shopify/datasets/proactive/ids'
import { TEST_CLIENT_ID, TEST_CLIENT_SECRET } from '../../test/upstreams/shopify/server'
import { INVENTORY_LEVELS_GET, SHOPIFY_API_VERSION } from '../packs/ecommerce-shopify/documents'
import { variablesFor } from '../packs/ecommerce-shopify/tools/inventory-levels-get'
import { proactiveShop, shopifyWrite, slackWeb, testUpstreamFetch } from './index'

const server: CallerScope = { kind: 'server', job: 'test-fakes', requestId: 'req-f' }
const run: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-r' }
const gw = exports as unknown as { ConnectGateway: Required<ConnectGateway> }
const call = (op: unknown, scope: CallerScope = server) => gw.ConnectGateway.testFakes(scope, op)
const value = async <T = Record<string, unknown>>(op: unknown): Promise<T> => {
  const r = await call(op)
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value as T
}
const proactive = (args: unknown) => ({ op: 'ext', name: 'proactive', args })

beforeEach(async () => {
  await value({ op: 'reset' })
})

describe('ext (failure 1)', () => {
  it('a run scope, an unknown name, a bad op shape or bad args: invalid_args, nothing applied', async () => {
    expect(await call(proactive({ shopifyStep: 2 }), run)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    for (const bad of [
      { op: 'ext' }, { op: 'ext', name: '' }, { op: 'ext', name: 'nope', args: {} }, { op: 'ext', name: 'proactive', args: { shopifyStep: 3 } },
      { op: 'ext', name: 'proactive', args: { shopifyStep: 2, extra: 1 } }, { op: 'ext', name: 'proactive', args: { turnPrivate: true } },
      { op: 'ext', name: 'proactive', extra: 1 }, { op: 'ext', name: 'proactive', args: null }, { op: 'ext', name: 'proactive', args: { shopifyStep: 2, slack: 'off', turnPrivate: true } },
    ]) {
      expect(await call(bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    }
    expect(proactiveShop.step).toBe(0)
    expect(EXTRA_SLACK_CHANNELS).toEqual([])
  })

  it('names the argument it refused', async () => {
    expect(await call(proactive({ shopifyStep: 3 }))).toMatchObject({ ok: false, error: { message: 'invalid arguments: ext.args.shopifyStep' } })
    expect(await call({ op: 'ext', name: 'nope' })).toMatchObject({ ok: false, error: { message: 'invalid arguments: ext.name' } })
  })

  it('proactive: a step, the channels and turnPrivate in one call, answered as the op\'s state; an empty call is a read', async () => {
    expect(await value(proactive({ shopifyStep: 2, slack: 'on', turnPrivate: true }))).toMatchObject({ shopifyStep: 2, slack: true, launchRoomPrivate: true })
    expect(await value(proactive({}))).toMatchObject({ shopifyStep: 2, slack: true, launchRoomPrivate: true })
    expect(slackWeb.channels.get('C0PROA0004')!.is_private).toBe(true)
  })
})

describe('reset (failure 2)', () => {
  it('puts the step at 0, takes the channels and the seeded orders away', async () => {
    await value(proactive({ shopifyStep: 2, slack: 'on' }))
    expect(shopifyWrite.orders.has(orderGid(4001))).toBe(true)
    await value({ op: 'reset' })
    expect(proactiveShop.step).toBe(0)
    expect(EXTRA_SLACK_CHANNELS).toEqual([])
    expect(slackWeb.channels.has('C0PROA0001')).toBe(false)
    expect(shopifyWrite.orders.has(orderGid(4001))).toBe(false)
    expect(await value(proactive({}))).toMatchObject({ shopifyStep: 0, slack: false, launchRoomPrivate: null })
  })
})

describe('state is unchanged (failure 3) and the seam serves the step (failure 4)', () => {
  it('state has the same keys with the fixture on as off', async () => {
    const off = Object.keys(await value({ op: 'state' })).sort()
    await value(proactive({ shopifyStep: 1, slack: 'on' }))
    expect(Object.keys(await value({ op: 'state' })).sort()).toEqual(off)
    expect(off).toEqual(['connect', 'fixtures', 'mcp', 'notes', 'shopify', 'shopifyWrite', 'web', 'accounts'].sort())
  })

  it('a step set through the hook is the stock the hub\'s own upstream seam answers on the proactive host', async () => {
    const token = (await (await testUpstreamFetch(new Request(`https://${PROACTIVE_SHOP_HOST}/admin/oauth/access_token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET }).toString(),
    }))).json() as { access_token: string }).access_token
    const available = async () => {
      const res = await testUpstreamFetch(new Request(`https://${PROACTIVE_SHOP_HOST}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query: INVENTORY_LEVELS_GET, variables: variablesFor({ sku: LOW_SKU }) }),
      }))
      const body = (await res.json()) as { data: { productVariants: { nodes: { inventoryItem: { inventoryLevels: { nodes: { quantities: { name: string; quantity: number }[] }[] } } }[] } } }
      return body.data.productVariants.nodes[0]!.inventoryItem.inventoryLevels.nodes[0]!.quantities.find(q => q.name === 'available')!.quantity
    }
    // The same token across the steps: the store isn't rebuilt between them.
    for (const [step, stock] of [[0, 12], [1, 9], [2, 5], [0, 12]] as const) {
      await value(proactive({ shopifyStep: step }))
      expect(await available(), `step ${step}`).toBe(stock)
    }
  })
})
