// The fake Shopify write store survives a restart of the isolate that serves it. On a deployed test build that's
// the singleton `__test-fakes__` SignIn DO; a restart there runs this module graph afresh, so each "restart" below is a
// fresh module instance (vi.resetModules, then import again) bound to the same storage. Ways it can fail, written first:
//  1. a token issued before the restart gets a 401 after it (the send fails definitely: the bug);
//  2. the stores (orders, stock, idempotency keys), the faults or the write log a spec counts go back to their start;
//  3. a `timeout` write, logged before the fake hangs, is lost if the isolate restarts while it hangs;
//  4. `reset` stops holding: its cleared logs come back after a restart, or it forgets the tokens (it keeps them);
//  5. over any mix of requests and restarts, the restored fake differs from one that never restarted.
// The kept copy from other code has its own list below.
// Storage is an in-memory stand-in for the DO's SyncKvStorage (get, put, delete, list by prefix in key order, values
// copied in and out as the DO's structured clone does); the last test runs the same binding on the DO's real storage.
import { env, runInDurableObject } from 'cloudflare:test'
import { test } from '@fast-check/vitest'
import { describe, expect, vi } from 'vitest'
import { FAKE_WRITE_OPS } from '../../test/upstreams/shopify/write/ops/index'
import {
  FakeShopifyWriteUpstream, SHOPIFY_WRITE_API_VERSION, SHOPIFY_WRITE_HOST, SHOPIFY_WRITE_TEST_CLIENT_ID,
  SHOPIFY_WRITE_TEST_CLIENT_SECRET, WRITE_LOG_NAMES,
} from '../../test/upstreams/shopify/write/server'
import { TEST_FAKES_DO_NAME, upstreamFor } from '../signin/signin'
import { bindWriteStore, WRITE_STORE_CORE_KEY, type FakeStorage } from './write-store'
import { MemStorage } from './mem-storage'

/** A fresh module instance of the seam and the hook, as an isolate restart builds them. */
async function restart() {
  vi.resetModules()
  const seam = await import('./index')
  const hook = await import('./fakes')
  return { seam, hook }
}
type Instance = Awaited<ReturnType<typeof restart>>

const tokenRequest = () =>
  new Request(`https://${SHOPIFY_WRITE_HOST}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: SHOPIFY_WRITE_TEST_CLIENT_ID, client_secret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }).toString(),
  })
const gqlRequest = (token: string, key: string, variables: Record<string, unknown>, signal?: AbortSignal) => {
  const op = FAKE_WRITE_OPS.find(o => o.key === key)!
  return new Request(`https://${SHOPIFY_WRITE_HOST}/admin/api/${SHOPIFY_WRITE_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query: op.document(variables), variables }),
    signal,
  })
}
const tagAdd = (token: string, tag: string, signal?: AbortSignal) =>
  gqlRequest(token, 'shopify.order.tag_add', { tags: [tag], id0: 'gid://shopify/Order/9001' }, signal)
const restock = (token: string, idempotencyKey: string, delta = 3) =>
  gqlRequest(token, 'shopify.inventory.restock', {
    input: { name: 'available', reason: 'restock', changes: [{ inventoryItemId: 'gid://shopify/InventoryItem/8001', locationId: 'gid://shopify/Location/601', delta, changeFromQuantity: null }] },
    idempotencyKey,
  })

const issue = async (i: Instance): Promise<string> => {
  const res = await i.seam.testUpstreamFetch(tokenRequest())
  expect(res.status).toBe(200)
  return ((await res.json()) as { access_token: string }).access_token
}
const op = (i: Instance, kv: FakeStorage, input: unknown) => {
  const r = i.hook.runHubFakesInDo(kv, input)
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value as Record<string, unknown>
}
type WriteState = { writes: { operation: string; outcome: string; replayed?: true }[]; orders: { id: string; tags: string[] }[]; faults: Record<string, string> }
const writeState = (i: Instance, kv: FakeStorage) => op(i, kv, { op: 'state' }).shopifyWrite as WriteState

describe('the fake write store across a restart (#619)', () => {
  test('a token saved before a restart still works after it; the stores, faults and write log carry over (failures 1, 2)', async () => {
    const kv = new MemStorage()
    const a = await restart()
    a.seam.attachFakeStorage(kv)
    const token = await issue(a)
    expect((await a.seam.testUpstreamFetch(tagAdd(token, 'before'))).status).toBe(200)
    expect((await a.seam.testUpstreamFetch(restock(token, 'key-1'))).status).toBe(200)
    op(a, kv, { op: 'set', shopifyWrite: { faults: { 'shopify.order.tag_add': 'refuse' } } })

    const b = await restart()
    expect(b.seam.shopifyWrite).not.toBe(a.seam.shopifyWrite)
    b.seam.attachFakeStorage(kv)
    // The saved token: answered, not a 401. The fault set before the restart still holds (the tag is refused).
    const refused = await b.seam.testUpstreamFetch(tagAdd(token, 'refused'))
    expect(refused.status).toBe(200)
    expect(((await refused.json()) as { data: { o0: { userErrors: unknown[] } } }).data.o0.userErrors).toHaveLength(1)
    op(b, kv, { op: 'set', shopifyWrite: { faults: { 'shopify.order.tag_add': 'succeed' } } })
    expect((await b.seam.testUpstreamFetch(tagAdd(token, 'after'))).status).toBe(200)
    // The same idempotency key answers the first answer again: stock moved once, before the restart.
    expect((await b.seam.testUpstreamFetch(restock(token, 'key-1'))).status).toBe(200)
    expect(b.seam.shopifyWrite.stock.get('gid://shopify/InventoryItem/8001|gid://shopify/Location/601')).toBe(13)

    const s = writeState(b, kv)
    expect(s.orders.find(o => o.id === 'gid://shopify/Order/9001')!.tags).toEqual(['existing', 'before', 'after'])
    expect(s.writes.map(w => [w.operation, w.outcome, w.replayed ?? false])).toEqual([
      ['shopify.order.tag_add', 'succeed', false],
      ['shopify.inventory.restock', 'succeed', false],
      ['shopify.order.tag_add', 'refuse', false],
      ['shopify.order.tag_add', 'succeed', false],
      ['shopify.inventory.restock', 'succeed', true],
    ])
    expect(b.seam.shopifyWrite.issuedTokens).toEqual([token])
    // The next token is a new one, not the first again.
    expect(await issue(b)).not.toBe(token)
  })
})

// An eval or candidate hub's DO storage can outlive a deploy, so a kept copy may come from other code. Ways it
// can fail: a stale API version, credentials, scope or fixture keeps answering after the code changed; a kept copy of
// an older shape is restored half or throws; `reset` can't clear a stale API version or credentials.
describe('kept state from other code (#687)', () => {
  const LOG_PREFIX = 'test-fakes:shopify-write:log:'
  const staleLog = { operation: 'shopify.order.tag_add', variables: { tags: ['old'], id0: 'gid://shopify/Order/9001' }, outcome: 'succeed' }
  const older = {
    // #649's first shape: no version, and the code-owned values kept beside the rest.
    orders: [{ id: 'gid://shopify/Order/9001', name: '#9001', tags: ['existing', 'old'] }], drafts: [], variants: [], products: [], orderFacts: [],
    stock: [], adjustments: 4, refundOrders: [], refunds: [], currency: 'EUR', faults: { 'shopify.order.tag_add': 'refuse' }, idempotent: [],
    issuedTokens: ['shpat_write_test_1'], scope: ['read_orders'], credentials: { clientId: 'old', clientSecret: 'old' }, apiVersion: '2025-01',
    tokens: ['shpat_write_test_1'], issued: 1,
  }
  test.each([
    ['an older shape (no version)', older],
    ['another version', { ...new FakeShopifyWriteUpstream().snapshot(), version: '0-deadbeef', tokens: ['shpat_write_test_1'], issued: 1 }],
    ['a foreign value', 'not a snapshot'],
    ['null', null],
  ])('%s is dropped with its logs, and the fake starts clean', async (_name, core) => {
    const kv = new MemStorage()
    kv.kv.put(WRITE_STORE_CORE_KEY, core)
    kv.kv.put(`${LOG_PREFIX}writes:0000000000`, staleLog)
    kv.kv.put(`${LOG_PREFIX}requests:0000000000`, { path: '/old', method: 'POST' })
    const fake = new FakeShopifyWriteUpstream()
    expect(bindWriteStore(fake, kv).restored).toBe(false)
    const fresh = new FakeShopifyWriteUpstream()
    expect(fake.snapshot()).toEqual(fresh.snapshot())
    for (const n of WRITE_LOG_NAMES) expect(fake[n]).toEqual([])
    expect([...kv.kv.m.keys()]).toEqual([WRITE_STORE_CORE_KEY])
    expect(kv.kv.get(WRITE_STORE_CORE_KEY)).toEqual(fresh.snapshot())
    // The dropped token is unknown; the code's API version, credentials and scope answer.
    expect((await fake.fetch(tagAdd('shpat_write_test_1', 'x'))).status).toBe(401)
    const res = await fake.fetch(tokenRequest())
    expect(res.status).toBe(200)
    const body = (await res.json()) as { access_token: string; scope: string }
    expect(body.scope).toBe(fresh.scope.join(','))
    const write = await fake.fetch(tagAdd(body.access_token, 'new'))
    expect(write.headers.get('X-Shopify-API-Version')).toBe(SHOPIFY_WRITE_API_VERSION)
    expect(((await write.json()) as { data: { o0: { userErrors: unknown[] } } }).data.o0.userErrors).toEqual([])
  })
})

// The same binding on the singleton test-fakes DO's real SQLite KV, after a token issued and a write served through
// the hub's own upstream path (signin.ts upstreamFor, which binds the store in the DO): a fresh fake bound to that
// storage, as a restarted isolate builds it, takes the saved token and holds the write.
describe('on the singleton test-fakes DO storage (#619)', () => {
  test('a fresh fake bound to the DO storage takes the token the DO issued and holds its write', async () => {
    const up = await upstreamFor(env)
    const res = await up(tokenRequest())
    const token = ((await res.json()) as { access_token: string }).access_token
    expect((await up(tagAdd(token, 'through-do'))).status).toBe(200)
    const stub = env.SIGNIN.get(env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))
    await runInDurableObject(stub, async (_instance, state) => {
      expect(state.storage.kv.get(WRITE_STORE_CORE_KEY)).toBeDefined()
      const fresh = new FakeShopifyWriteUpstream()
      bindWriteStore(fresh, state.storage)
      expect(fresh.issuedTokens).toContain(token)
      expect(fresh.writes.at(-1)).toMatchObject({ operation: 'shopify.order.tag_add', variables: { tags: ['through-do'] }, outcome: 'succeed' })
      const again = await fresh.fetch(tagAdd(token, 'after-restart'))
      expect(again.status).toBe(200)
      expect(fresh.orders.get('gid://shopify/Order/9001')!.tags).toContain('through-do')
    })
  })
})
