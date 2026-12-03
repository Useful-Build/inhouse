// Stage 1 M2-C (N13) Workers runtime tests for WriteGateway through `exports.WriteGateway` on workerd (test config).
// Verifies end-to-end RPC over ShopifyWriteSignIn DO and SignIn DO against the fake upstreams, plus ReadGateway isolation
// and Stage 2 A0's deployable mode (INHOUSE_TEST_BUILD off): a configured write runs, an unconfigured one sends nothing.
// Stage 2 A6: in that mode an MCP write and the write-tool list follow the hub's `MCP_WRITES` variable (on only when "on").
import { createExecutionContext, env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AccountStatus, CallerScope, ConnectGateway, HubResult, ReadGateway, ToolInfo, WriteGateway, WriteRequest } from '../index/contract'
import { WriteResultSchema } from '../index/schemas'
import { mintTestCode } from '../../test/upstreams/mcp/server'
import { WriteGateway as WriteGatewayClass } from './entry'
import { ConnectGateway as ConnectGatewayClass } from '../oauth/entry'
import { shopifyWrite } from '../testing/index'

const gw = exports as unknown as {
  ReadGateway: ReadGateway
  ConnectGateway: Required<ConnectGateway>
  WriteGateway: WriteGateway
}

const serverScope: CallerScope = { kind: 'server', job: 'outbox-test', requestId: 'req-w1' }
const runScope: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-r1' }

beforeEach(async () => {
  await gw.ConnectGateway.testFakes(serverScope, { op: 'reset' })
})

describe('WriteGateway through Worker exports (workerd)', () => {
  it('ReadGateway.listTools still returns reads only and callTool refuses writes', async () => {
    const listed = (await gw.ReadGateway.listTools(runScope)) as HubResult<ToolInfo[]>
    if (!listed.ok) throw new Error(listed.error.code)
    const names = listed.value.map(t => t.name)
    expect(names).not.toContain('shopify_order_tag_add')
    expect(names).not.toContain('slack_channel_post')
    expect(await gw.ReadGateway.callTool(runScope, 'shopify_order_tag_add', {})).toMatchObject({
      ok: false,
      error: { code: 'unknown_tool' },
    })
  })

  it('executes shopify.order.tag_add against the fake write store (never the read fixture) and honors fault switches', async () => {
    // Warm the read account so `shopify:store` has a connectedAtMs.
    const read = await gw.ReadGateway.callTool(runScope, 'orders_search', { first: 1 })
    expect(read.ok).toBe(true)
    const statusRes = (await env.SIGNIN.get(env.SIGNIN.idFromName('shopify:store')).status('shopify:store')) as HubResult<AccountStatus>
    if (!statusRes.ok || !statusRes.value.connectedAt) throw new Error('expected shopify:store connectedAt')
    const connectedAtMs = statusRes.value.connectedAt.ms

    const req: WriteRequest = {
      actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA',
      attempt: 1,
      requestId: 'req-shopify-1',
      accountId: 'shopify:store',
      expect: { connectedAtMs, shop: 'example-write' },
      operation: 'shopify.order.tag_add',
      args: { orderIds: ['gid://shopify/Order/9001'], tags: ['urgent'] },
    }
    const okRes = await gw.WriteGateway.runAction(req)
    expect(WriteResultSchema.safeParse(okRes).success).toBe(true)
    expect(okRes).toEqual({ ok: true, value: { ref: 'order 9001: urgent' } })

    const state1 = (await gw.ConnectGateway.testFakes(serverScope, { op: 'state' })) as HubResult<{
      shopifyWrite: { orders: { id: string; tags: string[] }[]; writes: unknown[] }
    }>
    if (!state1.ok) throw new Error(state1.error.code)
    expect(state1.value.shopifyWrite.writes).toHaveLength(1)
    expect(state1.value.shopifyWrite.orders.find(o => o.id === 'gid://shopify/Order/9001')!.tags).toEqual(['existing', 'urgent'])

    // Fault switch: refuse -> sent: no
    await gw.ConnectGateway.testFakes(serverScope, { op: 'set', shopifyWrite: { faults: { 'shopify.order.tag_add': 'refuse' } } })
    const refRes = await gw.WriteGateway.runAction({ ...req, attempt: 2 })
    expect(refRes).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })

    // Fault switch: timeout -> sent: unknown
    await gw.ConnectGateway.testFakes(serverScope, { op: 'set', shopifyWrite: { faults: { 'shopify.order.tag_add': 'timeout' } } })
    const toRes = await gw.WriteGateway.runAction({ ...req, attempt: 3 })
    expect(toRes).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })

    // Fault switch: broken_body -> sent: unknown
    await gw.ConnectGateway.testFakes(serverScope, { op: 'set', shopifyWrite: { faults: { 'shopify.order.tag_add': 'broken_body' } } })
    const brokenRes = await gw.WriteGateway.runAction({ ...req, attempt: 4 })
    expect(brokenRes).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    // The timeout fault hangs until the hub's real 15 s write deadline aborts it.
  }, 30_000)

  // Stage 1 M3-S1 (#443 P9): the write set's other operations through the real runtime's RPC answer (WriteGateway to the
  // write SignIn DO and back), each answer read as plain data; the throttle fault set on the test bundle's fake directly.
  it('executes shopify.order.tag_remove and shopify.draft_order.create, and answers a throttle with rate_limited', async () => {
    const read = await gw.ReadGateway.callTool(runScope, 'orders_search', { first: 1 })
    expect(read.ok).toBe(true)
    const statusRes = (await env.SIGNIN.get(env.SIGNIN.idFromName('shopify:store')).status('shopify:store')) as HubResult<AccountStatus>
    if (!statusRes.ok || !statusRes.value.connectedAt) throw new Error('expected shopify:store connectedAt')
    const base = {
      actionId: 'ac_DDDDDDDDDDDDDDDDDDDDDD', attempt: 1, requestId: 'req-shopify-2', accountId: 'shopify:store',
      expect: { connectedAtMs: statusRes.value.connectedAt.ms, shop: 'example-write' },
    }

    const removed = await gw.WriteGateway.runAction({ ...base, operation: 'shopify.order.tag_remove', args: { orderIds: ['gid://shopify/Order/9001', 'gid://shopify/Order/9003'], tags: ['vip', 'existing'] } })
    expect(WriteResultSchema.safeParse(removed).success).toBe(true)
    expect(removed).toEqual({ ok: true, value: { ref: 'orders 9001, 9003: removed vip, existing' } })
    expect(shopifyWrite.orders.get('gid://shopify/Order/9001')!.tags).toEqual([])
    expect(shopifyWrite.orders.get('gid://shopify/Order/9003')!.tags).toEqual([])

    const lines = [{ variantId: 'gid://shopify/ProductVariant/7002', quantity: 3 }]
    const drafted = await gw.WriteGateway.runAction({ ...base, attempt: 2, operation: 'shopify.draft_order.create', args: { lines, tags: ['sample'] } })
    expect(drafted).toEqual({ ok: true, value: { ref: 'draft order 1001: 3 items' } })
    expect(shopifyWrite.drafts).toEqual([{ id: 'gid://shopify/DraftOrder/1001', lines, tags: ['sample'] }])

    shopifyWrite.faults['shopify.draft_order.create'] = 'throttle'
    const throttled = await gw.WriteGateway.runAction({ ...base, attempt: 3, operation: 'shopify.draft_order.create', args: { lines } })
    expect(WriteResultSchema.safeParse(throttled).success).toBe(true)
    expect(throttled).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 100 }, sent: 'no' })
    expect(shopifyWrite.drafts).toHaveLength(1)

    // A stale account generation is refused before any write reaches the fake.
    const writes = shopifyWrite.writes.length
    const stale = await gw.WriteGateway.runAction({ ...base, attempt: 4, expect: { ...base.expect, connectedAtMs: base.expect.connectedAtMs + 1 }, operation: 'shopify.order.tag_remove', args: { orderIds: ['gid://shopify/Order/9002'], tags: ['x'] } })
    expect(stale).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect(shopifyWrite.writes).toHaveLength(writes)
  })

  it('executes slack.channel.post against FakeSlackWeb through postToSlack', async () => {
    const started = await gw.ConnectGateway.startConnect(serverScope, { accountId: 'slack:workspace', memberId: 'mem_test_0001' })
    if (!started.ok) throw new Error(started.error.code)
    const { code, state } = await mintTestCode(started.value.authorizeUrl)
    const done = await gw.ConnectGateway.completeConnect(serverScope, { state, code, memberId: 'mem_test_0001', actorKind: 'inhouse', iss: null })
    expect(done.ok).toBe(true)

    const statusRes = (await env.SIGNIN.get(env.SIGNIN.idFromName('slack:workspace')).status('slack:workspace')) as HubResult<AccountStatus>
    if (!statusRes.ok || !statusRes.value.connectedAt) throw new Error('expected slack connectedAt')

    const res = await gw.WriteGateway.runAction({
      actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB',
      attempt: 1,
      requestId: 'req-slack-1',
      accountId: 'slack:workspace',
      expect: { connectedAtMs: statusRes.value.connectedAt.ms },
      operation: 'slack.channel.post',
      args: { channelId: 'C0TEST0001', text: 'Tagged order #9001' },
    })
    expect(WriteResultSchema.safeParse(res).success).toBe(true)
    expect(res).toMatchObject({ ok: true, value: { ref: expect.stringMatching(/^#ops-alerts \(\d+\.\d+\)$/) } })
  })

  // Stage 2 A0 (live writes on): the deployable build (INHOUSE_TEST_BUILD off) runs a write when its app is configured and
  // refuses it, sending nothing, when not. The gateway here is built over the switched-off env; the write SignIn and the
  // Slack SignIn it reaches through their bindings keep the test env, so a write that does go out lands on the fakes.
  const deployableEnv = (drop: readonly string[] = []): Env => {
    const off: Record<string, unknown> = { ...(env as Env & { INHOUSE_TEST_BUILD?: string }) }
    for (const k of ['INHOUSE_TEST_BUILD', ...drop]) delete off[k]
    return off as unknown as Env
  }
  type FakesState = { shopifyWrite: { orders: { id: string; tags: string[] }[]; writes: unknown[]; requests: unknown[] }; web: { posts: unknown[] } }
  const fakesState = async (): Promise<FakesState> => {
    const st = (await gw.ConnectGateway.testFakes(serverScope, { op: 'state' })) as HubResult<FakesState>
    if (!st.ok) throw new Error(st.error.code)
    return st.value
  }
  const tagAdd = (connectedAtMs: number, attempt: number): WriteRequest => ({
    actionId: 'ac_CCCCCCCCCCCCCCCCCCCCCC',
    attempt,
    requestId: `req-off-${attempt}`,
    accountId: 'shopify:store',
    expect: { connectedAtMs, shop: 'example-write' },
    operation: 'shopify.order.tag_add',
    args: { orderIds: ['gid://shopify/Order/9001'], tags: ['a'] },
  })

  it('A0: deployable mode with the write app configured runs a Shopify write through the write core', async () => {
    expect((await gw.ReadGateway.callTool(runScope, 'orders_search', { first: 1 })).ok).toBe(true)
    const statusRes = (await env.SIGNIN.get(env.SIGNIN.idFromName('shopify:store')).status('shopify:store')) as HubResult<AccountStatus>
    if (!statusRes.ok || !statusRes.value.connectedAt) throw new Error('expected shopify:store connectedAt')
    const gate = new WriteGatewayClass(createExecutionContext(), deployableEnv())
    const r = await gate.runAction(tagAdd(statusRes.value.connectedAt.ms, 1))
    expect(r).toEqual({ ok: true, value: { ref: 'order 9001: a' } })
    const st = await fakesState()
    expect(st.shopifyWrite.writes).toHaveLength(1)
    expect(st.shopifyWrite.orders.find(o => o.id === 'gid://shopify/Order/9001')!.tags).toEqual(['existing', 'a'])
    // The core's own checks still hold: a stale account generation is refused before anything is sent.
    const stale = await gate.runAction(tagAdd(statusRes.value.connectedAt.ms + 1, 2))
    expect(stale).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect((await fakesState()).shopifyWrite.writes).toHaveLength(1)
  })

  it('A0: deployable mode with any write app value missing refuses not_configured, sent: no, and asks the store nothing', async () => {
    for (const missing of ['SHOPIFY_WRITE_CLIENT_SECRET', 'SHOPIFY_WRITE_CLIENT_ID', 'SHOPIFY_WRITE_SHOP']) {
      const before = await fakesState()
      const gate = new WriteGatewayClass(createExecutionContext(), deployableEnv([missing]))
      const r = await gate.runAction(tagAdd(1, 1))
      expect(r, missing).toEqual({ ok: false, error: { code: 'not_configured', message: 'connector not configured: shopify_write' }, sent: 'no' })
      const after = await fakesState()
      expect(after.shopifyWrite.requests, missing).toEqual(before.shopifyWrite.requests)
      expect(after.shopifyWrite.writes, missing).toEqual([])
    }
  })

  it('A0: deployable mode posts to Slack only once the Slack account is active', async () => {
    const gate = new WriteGatewayClass(createExecutionContext(), deployableEnv())
    const post = (connectedAtMs: number, attempt: number): WriteRequest => ({
      actionId: 'ac_EEEEEEEEEEEEEEEEEEEEEE', attempt, requestId: `req-off-slack-${attempt}`, accountId: 'slack:workspace',
      expect: { connectedAtMs }, operation: 'slack.channel.post', args: { channelId: 'C0TEST0001', text: 'Tagged order #9001' },
    })
    // Not signed in: refused, nothing posted. Durable Object storage carries over between tests in this file (an earlier
    // test signs Slack in), so sign it out first and check it isn't active: this proves the "account not active" gate,
    // not the stale-generation one.
    await gw.ConnectGateway.disconnect(serverScope, 'slack:workspace')
    const before = (await env.SIGNIN.get(env.SIGNIN.idFromName('slack:workspace')).status('slack:workspace')) as HubResult<AccountStatus>
    expect(before.ok && before.value.state).not.toBe('active')
    expect(await gate.runAction(post(1, 1))).toMatchObject({ ok: false, error: { code: 'not_configured' }, sent: 'no' })
    expect((await fakesState()).web.posts).toEqual([])

    const started = await gw.ConnectGateway.startConnect(serverScope, { accountId: 'slack:workspace', memberId: 'mem_test_0001' })
    if (!started.ok) throw new Error(started.error.code)
    const { code, state } = await mintTestCode(started.value.authorizeUrl)
    expect((await gw.ConnectGateway.completeConnect(serverScope, { state, code, memberId: 'mem_test_0001', actorKind: 'inhouse', iss: null })).ok).toBe(true)
    const statusRes = (await env.SIGNIN.get(env.SIGNIN.idFromName('slack:workspace')).status('slack:workspace')) as HubResult<AccountStatus>
    if (!statusRes.ok || !statusRes.value.connectedAt) throw new Error('expected slack connectedAt')
    const res = await gate.runAction(post(statusRes.value.connectedAt.ms, 2))
    expect(res).toMatchObject({ ok: true, value: { ref: expect.stringMatching(/^#ops-alerts \(\d+\.\d+\)$/) } })
    expect((await fakesState()).web.posts).toHaveLength(1)
  })

  // Stage 2 A6: the hub's half of the master switch for connected tools' writes is its `MCP_WRITES` variable.
  const mcpWrite = (attempt: number): WriteRequest => ({
    actionId: 'ac_FFFFFFFFFFFFFFFFFFFFFF', attempt, requestId: `req-off-mcp-${attempt}`, accountId: 'mcp:notes',
    expect: { connectedAtMs: 1, generation: 1, defHash: 'a'.repeat(64), policyRev: 1 },
    operation: 'mcp.tool.call', args: { tool: 'create_note', arguments: { title: 'x' } },
  })
  const withVar = (value: string | undefined): Env => {
    const e = deployableEnv(['MCP_WRITES']) as Env & { MCP_WRITES?: string }
    return (value === undefined ? e : { ...e, MCP_WRITES: value }) as Env
  }

  it('A6: deployable mode with MCP_WRITES unset (the template\'s default) or anything but "on" refuses every MCP write and lists none', async () => {
    for (const value of [undefined, '', 'off', 'On', 'ON', ' on', 'true', '1']) {
      const gate = new WriteGatewayClass(createExecutionContext(), withVar(value))
      expect(await gate.runAction(mcpWrite(1)), String(value)).toEqual({ ok: false, error: { code: 'not_configured', message: 'connector not configured: mcp_writes_off' }, sent: 'no' })
      const connect = new ConnectGatewayClass(createExecutionContext(), withVar(value))
      expect(await connect.listWriteTools(serverScope), String(value)).toEqual({ ok: true, value: [] })
    }
    // The scope is still checked first when off.
    expect(await new ConnectGatewayClass(createExecutionContext(), withVar(undefined)).listWriteTools(runScope)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  it('A6: deployable mode with MCP_WRITES exactly "on" passes the switch and asks the connection, which refuses an unknown one', async () => {
    const gate = new WriteGatewayClass(createExecutionContext(), withVar('on'))
    const r = await gate.runAction(mcpWrite(2))
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(r.ok === false && r.error.message).not.toBe('connector not configured: mcp_writes_off')
  })
})
