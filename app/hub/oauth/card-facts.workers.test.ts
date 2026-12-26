// Workers runtime test (card details): `ConnectGateway.cardFacts` through the real runtime's RPC answer
// (the gateway to the write SignIn DO and back) against the fake write store, read as plain data; a run scope and a
// malformed request are refused before anything is read. With live writes on, the deployable
// hub (INHOUSE_TEST_BUILD off) reads when the write app is configured, and with no write config answers `not_configured`
// at the gateway and at the write SignIn, and asks the store nothing.
import { createExecutionContext, env, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AccountStatus, AccountSummary, CallerScope, CardFacts, ConnectGateway, HubResult, ReadGateway } from '../index/contract'
import { CardFactsSchema, hubResultSchema } from '../index/schemas'
import { ConnectGateway as ConnectGatewayClass } from './entry'
import { ShopifyWriteSignIn } from '../packs/ecommerce-shopify/write/signin'
import { SHOPIFY_WRITE_SIGNIN_ACCOUNT } from '../packs/ecommerce-shopify/write/provider'
import { shopifyWrite } from '../testing/index'
import { movedName } from '../signin/move'

const gw = exports as unknown as { ConnectGateway: Required<ConnectGateway>; ReadGateway: ReadGateway }
const serverScope: CallerScope = { kind: 'server', job: 'card-facts-test', requestId: 'req-cf1' }
const runScope: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-r1' }

beforeEach(async () => {
  await gw.ConnectGateway.testFakes(serverScope, { op: 'reset' })
})

describe('ConnectGateway.cardFacts through Worker exports (workerd)', () => {
  it('reads an order and a variant from the fake write store, and refuses a run scope and a bad request', async () => {
    // Warm the account so `shopify:store` has a connectedAtMs.
    expect((await gw.ReadGateway.callTool(runScope, 'orders_search', { first: 1 })).ok).toBe(true)
    const st = (await env.SIGNIN.get(env.SIGNIN.idFromName(movedName('shopify:store'))).status('shopify:store')) as HubResult<AccountStatus>
    if (!st.ok || !st.value.connectedAt) throw new Error('expected shopify:store connectedAt')
    const req = {
      accountId: 'shopify:store' as const, expect: { connectedAtMs: st.value.connectedAt.ms, shop: 'example-write' },
      orderIds: ['gid://shopify/Order/9001'], variantIds: ['gid://shopify/ProductVariant/7001'],
    }
    const r = (await gw.ConnectGateway.cardFacts(serverScope, req)) as HubResult<CardFacts>
    expect(hubResultSchema(CardFactsSchema).safeParse(r).success).toBe(true)
    expect(r).toEqual({
      ok: true,
      value: {
        orders: [{ id: 'gid://shopify/Order/9001', found: true, name: '#9001', customer: 'Alex Moore', total: { amount: '642.10', currencyCode: 'USD' } }],
        variants: [{ id: 'gid://shopify/ProductVariant/7001', found: true, product: 'Linen shirt', variant: 'M', sku: 'LIN-M' }],
      },
    })
    // Names are read for the write app's own store only, and only where the read connection is that store's.
    const stock = { accountId: req.accountId, shop: req.expect.shop, locationId: 'gid://shopify/Location/1' }
    expect(await gw.ConnectGateway.cardStock!(serverScope, stock)).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(await gw.ConnectGateway.cardStock!(serverScope, { ...stock, shop: 'other-store' })).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(await gw.ConnectGateway.cardStock!(runScope, stock)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await gw.ConnectGateway.cardFacts(runScope, req)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await gw.ConnectGateway.cardFacts(serverScope, { ...req, orderIds: ['gid://shopify/Customer/1'] })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  // Live writes on: the deployable build (INHOUSE_TEST_BUILD off) reads card facts and the store's currency
  // when the write app is configured, and answers not_configured / no currency, reading nothing, when not (keyed on the config,
  // not the build). The gateway is built over the switched-off env; the write SignIn it
  // reaches through its binding keeps the test env, so a read that does go out lands on the fake write store.
  const deployableEnv = (drop: readonly string[] = []): Env => {
    const off: Record<string, unknown> = { ...(env as Env & { INHOUSE_TEST_BUILD?: string }) }
    for (const k of ['INHOUSE_TEST_BUILD', ...drop]) delete off[k]
    return off as unknown as Env
  }

  it('deployable mode with the write app configured reads card facts and the store currency', async () => {
    expect((await gw.ReadGateway.callTool(runScope, 'orders_search', { first: 1 })).ok).toBe(true)
    const st = (await env.SIGNIN.get(env.SIGNIN.idFromName(movedName('shopify:store'))).status('shopify:store')) as HubResult<AccountStatus>
    if (!st.ok || !st.value.connectedAt) throw new Error('expected shopify:store connectedAt')
    const gate = new ConnectGatewayClass(createExecutionContext(), deployableEnv())
    const r = await gate.cardFacts(serverScope, {
      accountId: 'shopify:store', expect: { connectedAtMs: st.value.connectedAt.ms, shop: 'example-write' },
      orderIds: ['gid://shopify/Order/9001'], variantIds: [],
    })
    expect(r).toMatchObject({ ok: true, value: { orders: [{ id: 'gid://shopify/Order/9001', found: true, name: '#9001' }] } })
    expect(shopifyWrite.reads.length).toBeGreaterThan(0)
    const listed = (await gate.listAccounts(serverScope)) as HubResult<AccountSummary[]>
    if (!listed.ok) throw new Error(listed.error.code)
    expect(listed.value.find(a => a.connector === 'shopify')).toMatchObject({ shop: 'example-write', currency: 'USD' })
  })

  it('deployable mode with any write app value missing answers not_configured at the gateway and the write SignIn, and reads nothing', async () => {
    const req = {
      accountId: 'shopify:store' as const, expect: { connectedAtMs: 1, shop: 'example-write' },
      orderIds: ['gid://shopify/Order/9001'], variantIds: ['gid://shopify/ProductVariant/7001'],
    }
    for (const missing of ['SHOPIFY_WRITE_CLIENT_SECRET', 'SHOPIFY_WRITE_CLIENT_ID', 'SHOPIFY_WRITE_SHOP']) {
      const off = deployableEnv([missing])
      const before = shopifyWrite.requests.length
      const gate = new ConnectGatewayClass(createExecutionContext(), off)
      expect(await gate.cardFacts(serverScope, req), missing).toMatchObject({ ok: false, error: { code: 'not_configured' } })
      const ns = env.SHOPIFY_WRITE_SIGNIN
      const id = ns.idFromName(SHOPIFY_WRITE_SIGNIN_ACCOUNT)
      const viaSignIn = await runInDurableObject(ns.get(id), (_i, state) => new ShopifyWriteSignIn(state, off).cardFacts(req))
      expect(viaSignIn, missing).toMatchObject({ ok: false, error: { code: 'not_configured' } })
      expect(await runInDurableObject(ns.get(id), (_i, state) => new ShopifyWriteSignIn(state, off).shopCurrency()), missing).toBeNull()
      const listed = (await gate.listAccounts(serverScope)) as HubResult<AccountSummary[]>
      if (!listed.ok) throw new Error(listed.error.code)
      const row = listed.value.find(a => a.connector === 'shopify')
      expect(row && 'currency' in row, missing).toBe(false)
      // Nothing reached the fake write store: no token grant, no query.
      expect(shopifyWrite.requests.length, missing).toBe(before)
      expect(shopifyWrite.reads, missing).toEqual([])
    }
  })
})
