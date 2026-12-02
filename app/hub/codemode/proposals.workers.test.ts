// Writes from a script (Stage 1 M4-K3, N48) on workerd (the test config): the Worker's own ReadGateway.callTool with
// `propose` (index.ts, test-shop.ts), real Dynamic Workers through env.LOADER, the real SignIn objects and M4-F's fixture
// servers. Each test prepares its own `mcp:<unique>` connection. Ways it could fail, written first:
//  1. the entrypoint refuses `propose`, or drops it before code_run, or hands proposals back inside `data`;
//  2. `propose` on any tool but code_run runs that tool;
//  3. `name` (listTools' option) runs a call as if it weren't there;
//  4. a write in a script that wasn't admitted (no `propose`) proposes, or a script that failed after proposing hands
//     its proposals over;
//  5. a proposed connection write reaches its server (the control: the script's read on the same server does).
import { env, reset, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, CallToolValue, ConnectGateway, HubResult, ReadGateway } from '../index/contract'
import { attachFakeStorage, mcpFixtures, testUpstreams } from '../testing/index'
import { createShopifyUpstream } from '../../test/upstreams/shopify/server'
import { dataset } from '../../test/upstreams/shopify/recordings/fixture/dataset'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { TEST_FAKES_DO_NAME } from '../signin/signin'

const SHOP_HOST = 'example-fixture.myshopify.com'
const MODERN = `https://${HOSTS.modern}`
const run: CallerScope = { kind: 'run', runId: 'run-k3-1', principalId: 'p-1', requestId: 'req-k3' }
const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-k3-s' }
const actor = { kind: 'inhouse' as const, memberId: 'mem_test_k3' }
const gw = exports as unknown as { ReadGateway: ReadGateway; ConnectGateway: ConnectGateway }

vi.setConfig({ testTimeout: 15_000 })

let n = 0
const unique = () => `wkp${Date.now().toString(36)}${(n++).toString(36)}`.slice(0, 20)

beforeEach(async () => {
  await reset()
  testUpstreams.set(SHOP_HOST, createShopifyUpstream(dataset))
  // The fixtures' log is kept in the singleton test-fakes DO's storage (testing/fixture-log-store.ts), which only that DO
  // may write: reset them inside it, bound to its storage as the reset above left it.
  await runInDurableObject(env.SIGNIN.get(env.SIGNIN.idFromName(TEST_FAKES_DO_NAME)), (_o, state) => {
    attachFakeStorage(state.storage)
    mcpFixtures.reset()
  })
})
afterEach(() => {
  testUpstreams.set(SHOP_HOST, createShopifyUpstream(dataset))
  testUpstreams.set(HOSTS.modern, mcpFixtures.fetch)
})

const destinations = (mcp: string) => ({ mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null })

/** Prepares `mcp:<slug>` on `url`, confirms `reads` and `writes`, and trusts it. */
async function connect(url: string, reads: string[], writes: string[]): Promise<string> {
  const slug = unique()
  const accountId = `mcp:${slug}`
  const prepared = await gw.ConnectGateway.prepareConnection(server, { actor, slug, adminMaySignIn: false, binding: { transport: 'https', path: 'none', destinations: destinations(url), settings: {} } })
  expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
  const listed = await gw.ConnectGateway.listConnectionTools(server, { actor, accountId })
  if (!listed.ok) throw new Error(listed.error.code)
  const t = listed.value
  const pick = (name: string, mode: 'read' | 'write') => ({ name, defHash: t.tools.find(x => x.name === name)!.defHash, mode })
  const confirmed = await gw.ConnectGateway.confirmConnectionTools(server, { actor, accountId, generation: t.generation, ifRev: t.policyRev, tools: [...reads.map(r => pick(r, 'read')), ...writes.map(w => pick(w, 'write'))] })
  expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
  const view = await gw.ConnectGateway.getConnection(server, { actor, accountId })
  if (!view.ok) throw new Error(view.error.code)
  const trusted = await gw.ConnectGateway.setTrusted(server, { actor, accountId, trusted: true, ifRev: view.value.policyRev })
  expect(trusted.ok, JSON.stringify(trusted)).toBe(true)
  return slug
}

const codeRun = (code: string, options?: { propose: boolean }): Promise<HubResult<CallToolValue>> =>
  options ? gw.ReadGateway.callTool(run, 'code_run', { code }, options) : gw.ReadGateway.callTool(run, 'code_run', { code })
const toolCalls = (path: string) => mcpFixtures.log.for(HOSTS.modern, path).filter(e => e.rpc === 'tools/call')

describe('1: the entrypoint takes `propose` and hands proposals back in their own field', () => {
  it('40 tags in the real sandbox: 40 proposals, a small result, nothing written', async () => {
    const r = await codeRun(`
      const page = await tools.shopify.products_search({ stockBelow: 1 })
      let proposed = 0
      for (let i = 0; i < 40; i++) {
        const a = await tools.shopify.order_tag_add({ orderId: 'gid://shopify/Order/' + (1000 + i), tags: ['vip'] })
        if (a && a.proposed === true) proposed++
      }
      return { proposed, read: page !== null }`, { propose: true })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    if (!r.ok) return
    expect(r.value.data).toMatchObject({ result: { proposed: 40, read: true }, calls: 1 })
    expect(JSON.stringify(r.value.data)).not.toContain('order_tag_add')
    expect(r.value.proposals).toHaveLength(40)
    expect(r.value.proposals![0]).toMatchObject({ tool: 'shopify_order_tag_add', args: { tags: ['vip'] } })
  })

  it('a script that returns a list of its own: still in `data`, and no proposals', async () => {
    const r = await codeRun(`return { proposals: [{ tool: 'shopify_refund_create', args: {} }] }`, { propose: true })
    expect(r.ok && r.value).toEqual({ data: { result: { proposals: [{ tool: 'shopify_refund_create', args: {} }] }, calls: 0, ms: expect.any(Number) }, proposals: [] })
  })
})

describe('2 and 3: options a call may not carry', () => {
  it('`propose` on another tool is refused, and the same tool without it runs (the control)', async () => {
    expect(await gw.ReadGateway.callTool(run, 'products_search', { stockBelow: 1 }, { propose: true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect((await gw.ReadGateway.callTool(run, 'products_search', { stockBelow: 1 })).ok).toBe(true)
  })

  it('`name` on a call is refused, with or without `propose`', async () => {
    for (const options of [{ name: 'code_run' }, { name: 'code_run', propose: true }]) {
      expect(await gw.ReadGateway.callTool(run, 'code_run', { code: 'return 1' }, options as never), JSON.stringify(options)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    }
  })
})

describe('4: not admitted, or not clean, proposes nothing', () => {
  it('without `propose` a write throws inside the script and the answer has no proposals', async () => {
    const r = await codeRun(`try { await tools.shopify.order_tag_add({ orderId: 'x', tags: ['vip'] }); return 'reached' } catch (e) { return String(e && e.message) }`)
    expect(r.ok && r.value).toEqual({ data: { result: expect.stringMatching(/^unknown_tool: /), calls: 1, ms: expect.any(Number) } })
  })

  it('an error after a proposal drops it; the same proposal in a clean script is handed over (the control)', async () => {
    const failed = await codeRun(`await tools.shopify.order_tag_add({ orderId: 'x', tags: ['vip'] }); throw new Error('later')`, { propose: true })
    expect(failed.ok && failed.value.proposals).toBeUndefined()
    expect(failed.ok && failed.value.data).toMatchObject({ error: expect.stringContaining('later') })
    const clean = await codeRun(`await tools.shopify.order_tag_add({ orderId: 'x', tags: ['vip'] }); return 1`, { propose: true })
    expect(clean.ok && clean.value.proposals).toEqual([{ tool: 'shopify_order_tag_add', args: { orderId: 'x', tags: ['vip'] } }])
  })
})

describe('5: a trusted connection\'s write is proposed, never sent', () => {
  it('the write is a proposal by our name and its server sees only the read', async () => {
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], ['notes_write'])
    const r = await codeRun(`
      const found = await tools.${slug}.notes_search({ query: 'fern' })
      await tools.${slug}.notes_write({ folder: 'ops', text: 'restock' })
      return found.texts.length`, { propose: true })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.ok && r.value.proposals).toEqual([{ tool: `${slug}_notes_write`, args: { folder: 'ops', text: 'restock' } }])
    expect(toolCalls('/open/mcp').map(e => e.tool)).toEqual(['notes_search'])
  })
})
