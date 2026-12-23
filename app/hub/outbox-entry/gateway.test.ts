// Stage 1 M2-C Node tests for WriteGateway, Shopify write (ShopifyWriteCore), and Slack outbox posting.
// Proves:
// 1. Unknown operations and malformed requests are refused with `sent: 'no'`.
// 2. ReadGateway (`listReadyTools` / `callReadyTool`) lists reads only and refuses writes.
// 3. With no Shopify write credentials, the answer is `not_configured` (`sent: 'no'`), never falling back to the read token.
// 4. Paused account and changed `connectedAtMs` are refused with `sent: 'no'`, including when the change lands during an awaited step.
// 5. Each Shopify write fault switch (`succeed`, `refuse`, `timeout`, `broken_body`) maps to ok, definite refusal (`sent: 'no'`), or unknown (`sent: 'unknown'`).
//    The same for every Shopify operation, plus `throttle` (`rate_limited`, `sent: 'no'`, `retryAfterMs`),
//    a multi-order call's partial outcome, and one upstream request per hub call (see shopify-ops.test.ts).
// 6. Slack outbox posts reuse `postToSlack` (bounds, single escape, channel re-check, fixed params) and return safe refs only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, CallerScope, HubResult, WriteRequest } from '../index/contract'
import { WriteResultSchema } from '../index/schemas'
import { hubError, ok } from '../index/errors'
import { parseKeyRing } from '../crypto/keyring'
import { connectors } from '../connectors/index'
import { buildRegistry, callReadyTool, listReadyTools } from '../registry/registry'
import { MemStore, ringJson, START_MS } from '../signin/testing/kit'
import { ShopifyWriteCore } from '../packs/ecommerce-shopify/write/core'
import {
  parseShopifyWriteConfig,
  SHOPIFY_WRITE_ACCOUNT,
} from '../packs/ecommerce-shopify/write/provider'
import { postSlackOutboxAction, type AsBot, type SlackOutboxStub } from '../connectors/slack/outbox'
import { connectSlack, deliveryWorld, must, SLACK, signInSlack, type DeliveryWorld } from '../connectors/slack/testing/kit'
import { removeConnection } from '../connections/gateway'
import { firstAdmin, server } from '../connections/testing/kit'
import {
  createShopifyWriteUpstream,
  SHOPIFY_WRITE_SHOP,
  SHOPIFY_WRITE_TEST_CLIENT_ID,
  SHOPIFY_WRITE_TEST_CLIENT_SECRET,
} from '../../test/upstreams/shopify/write/server'
import { runWriteAction, type WriteGatewayDeps } from './gateway'
import { MCP_ARGS_CAPS } from '../../shared/mcp-args-guard'

const CONNECTED_AT_MS = START_MS

const makeAccountStatus = (overrides: Partial<AccountStatus> = {}): AccountStatus => ({
  accountId: SHOPIFY_WRITE_ACCOUNT,
  state: 'active',
  kid: 'k1',
  expiresAt: { iso: new Date(START_MS + 3600_000).toISOString(), ms: START_MS + 3600_000 },
  scopes: ['read_orders'],
  lastError: null,
  paused: false,
  kind: 'client_credentials',
  connectedBy: null,
  connectedAt: { iso: new Date(CONNECTED_AT_MS).toISOString(), ms: CONNECTED_AT_MS },
  revokeFailedAt: null,
  needsReconnect: false,
  ...overrides,
})

const baseShopifyReq = (overrides: Partial<WriteRequest> = {}): WriteRequest => ({
  actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA',
  attempt: 1,
  requestId: 'req-write-1',
  accountId: SHOPIFY_WRITE_ACCOUNT,
  expect: { connectedAtMs: CONNECTED_AT_MS, shop: SHOPIFY_WRITE_SHOP },
  operation: 'shopify.order.tag_add',
  args: { orderIds: ['gid://shopify/Order/9001'], tags: ['priority', 'rush'] },
  ...overrides,
})

const baseSlackReq = (overrides: Partial<WriteRequest> = {}): WriteRequest => ({
  actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB',
  attempt: 1,
  requestId: 'req-write-2',
  accountId: SLACK,
  expect: { connectedAtMs: 0 },
  operation: 'slack.channel.post',
  args: { channelId: 'C0TEST0001', text: 'Order #9001 tagged priority' },
  ...overrides,
})

let logs: string[] = []
beforeEach(() => {
  logs = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)))
})
afterEach(() => vi.restoreAllMocks())

function shopifyWorld(opts: {
  configured?: boolean
  /** The write app's store, read on every `config()` call (so a test can change it mid-write). */
  shop?: () => string
  status?: () => Promise<HubResult<AccountStatus>>
  upstreamWrap?: (inner: (req: Request) => Promise<Response>) => (req: Request) => Promise<Response>
  writeTimeoutMs?: number
} = {}) {
  const store = new MemStore()
  const fake = createShopifyWriteUpstream()
  let now = START_MS
  const ring = parseKeyRing(ringJson(['k1'], 'k1'))
  const config = () => opts.configured === false
    ? null
    : { shop: opts.shop?.() ?? SHOPIFY_WRITE_SHOP, clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }
  const upstreamFn = opts.upstreamWrap ? opts.upstreamWrap(fake.fetch) : fake.fetch
  const core = new ShopifyWriteCore({
    store,
    now: () => now,
    upstream: async () => upstreamFn,
    keyring: async () => ring,
    config,
    accountStatus: opts.status ?? (async () => ok(makeAccountStatus())),
    writeTimeoutMs: opts.writeTimeoutMs,
  })
  const deps: WriteGatewayDeps = {
    shopifyWrite: input => core.run(input),
    slackChannelPost: async () => ({ ok: false, error: { code: 'not_configured', message: 'connector not configured' }, sent: 'no' }),
    mcpToolCall: async () => { throw new Error('no MCP write here') },
    now: () => now,
  }
  return { store, fake, core, deps, setNow: (ms: number) => { now = ms } }
}

describe('WriteGateway schema & operation checks', () => {
  it('refuses unknown operations with unknown_tool and sent: no', async () => {
    const w = shopifyWorld()
    for (const op of ['shopify.order.refund', 'shopify.order.cancel', 'slack.dm.send', 'orders_update']) {
      const r = await runWriteAction(w.deps, { ...baseShopifyReq(), operation: op as never })
      expect(WriteResultSchema.safeParse(r).success).toBe(true)
      expect(r).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })

  it('refuses malformed requests with invalid_args and sent: no', async () => {
    const w = shopifyWorld()
    const bads: unknown[] = [
      null,
      'shopify.order.tag_add',
      {},
      { ...baseShopifyReq(), attempt: 0 },
      { ...baseShopifyReq(), attempt: 1.5 },
      { ...baseShopifyReq(), actionId: '' },
      { ...baseShopifyReq(), accountId: 'Bad Account' },
      { ...baseShopifyReq(), expect: { connectedAtMs: -1 } },
      { ...baseShopifyReq(), expect: { connectedAtMs: CONNECTED_AT_MS, shop: 'Not A Handle' } },
      { ...baseShopifyReq(), expect: { connectedAtMs: CONNECTED_AT_MS, shop: SHOPIFY_WRITE_SHOP, extra: 1 } },
      { ...baseShopifyReq(), expect: { connectedAtMs: CONNECTED_AT_MS } },
      { ...baseShopifyReq(), extraField: true },
      { ...baseShopifyReq(), args: { orderIds: ['1234'], tags: ['a'] } },
      { ...baseShopifyReq(), args: { orderIds: ['gid://shopify/Order/9001'], tags: [] } },
      { ...baseShopifyReq(), args: { orderIds: ['gid://shopify/Order/9001'], tags: ['1', '2', '3', '4', '5', '6'] } },
      { ...baseShopifyReq(), args: { orderIds: ['gid://shopify/Order/9001'], tags: ['bad,tag'] } },
      { ...baseShopifyReq(), args: { orderIds: ['gid://shopify/Order/9001'], tags: ['ok'], extra: 1 } },
      // The list form only (M2's one `orderId` is gone), 1 to 5 distinct orders per hub call.
      { ...baseShopifyReq(), args: { orderId: 'gid://shopify/Order/9001', tags: ['ok'] } },
      { ...baseShopifyReq(), args: { orderIds: [], tags: ['ok'] } },
      { ...baseShopifyReq(), args: { orderIds: ['gid://shopify/Order/9001', 'gid://shopify/Order/9001'], tags: ['ok'] } },
      { ...baseShopifyReq(), args: { orderIds: [1, 2, 3, 4, 5, 6].map(n => `gid://shopify/Order/${n}`), tags: ['ok'] } },
      { ...baseShopifyReq(), args: { orderIds: 'gid://shopify/Order/9001', tags: ['ok'] } },
      { ...baseShopifyReq(), accountId: SLACK },
    ]
    for (const bad of bads) {
      const r = await runWriteAction(w.deps, bad as WriteRequest)
      expect(WriteResultSchema.safeParse(r).success, JSON.stringify(bad)).toBe(true)
      expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })

  // Stage 1 M4's write pins (generation, defHash, policyRev) are in the contract before any operation reads them.
  // A request that carries them is refused as it was before M4-A, never sent with them unread. Control: the same
  // request without them goes out.
  it('refuses a write that carries the MCP pins, with invalid_args and sent: no, and sends nothing', async () => {
    const w = shopifyWorld()
    const pins = { generation: 3, defHash: 'a'.repeat(64), policyRev: 7 }
    for (const extra of [pins, { generation: 3 }, { defHash: pins.defHash }, { policyRev: 7 }]) {
      const req = { ...baseShopifyReq(), expect: { ...baseShopifyReq().expect, ...extra } }
      const r = await runWriteAction(w.deps, req as WriteRequest)
      expect(WriteResultSchema.safeParse(r).success).toBe(true)
      expect(r, JSON.stringify(extra)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
    expect(await runWriteAction(w.deps, baseShopifyReq())).toMatchObject({ ok: true })
  })
})

// Defence in depth: the hub refuses what the product's schema refuses, whatever stored the call (a card from before the
// check, a forged row). Own `__proto__` keys are built through JSON.parse, the only way a body carries one.
describe('WriteGateway MCP arguments', () => {
  const PINS = { generation: 3, defHash: 'a'.repeat(64), policyRev: 7, authority: 'approval' as const }
  const mcpReq = (args: unknown): WriteRequest => ({
    actionId: 'ac_CCCCCCCCCCCCCCCCCCCCCC', attempt: 1, requestId: 'req-mcp-1', accountId: 'mcp:notes',
    expect: { connectedAtMs: CONNECTED_AT_MS, ...PINS }, operation: 'mcp.tool.call', args,
  } as WriteRequest)
  const mcpWorld = () => {
    const sent: unknown[] = []
    const deps: WriteGatewayDeps = {
      shopifyWrite: async () => { throw new Error('no Shopify write here') },
      slackChannelPost: async () => { throw new Error('no Slack write here') },
      mcpToolCall: async input => { sent.push(input); return { ok: true, value: { summary: 'done' }, sent: 'yes' } as never },
    }
    return { sent, deps }
  }

  it('refuses reserved keys and format characters at any depth with invalid_args and sent: no, and sends nothing', async () => {
    const w = mcpWorld()
    const bad = [
      JSON.parse('{"tool":"notes_write","arguments":{"__proto__":{"x":"a\u200fb"}}}'),
      JSON.parse('{"tool":"notes_write","arguments":{"a":[{"__proto__":1}]}}'),
      JSON.parse('{"tool":"notes_write","arguments":{"constructor":"x"}}'),
      JSON.parse('{"tool":"notes_write","arguments":{"n":{"prototype":null}}}'),
      { tool: 'notes_write', arguments: { text: 'approve \u202e001' } },
      { tool: 'notes_write', arguments: { ['key\u200b']: 1 } },
    ]
    for (const args of bad) {
      const r = await runWriteAction(w.deps, mcpReq(args))
      expect(WriteResultSchema.safeParse(r).success).toBe(true)
      expect(r, JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.sent).toEqual([])
  })

  /** `depth` nested 128-byte names over 1,200 values: about 160 KB of JSON; at 7 the card's lines pass 512 KB. */
  const chain = (depth: number): Record<string, unknown> => {
    const name = (k: number, c: string) => `${k}${c.repeat(128 - String(k).length)}`
    let v: Record<string, unknown> = Object.fromEntries(Array.from({ length: 1200 }, (_, j) => [name(j, 'v'), 1]))
    for (let d = depth - 1; d >= 0; d--) v = { [name(d, 'n')]: v }
    return v
  }

  // The hub holds the product's own caps and character rule (shared/mcp-args-guard.ts), so a stored call past them
  // (a card from before a change, a forged row) never goes out; what passes goes out exactly as it came, joiners and all.
  it('refuses arguments past the shared caps, a tag or format character, or a joiner in a name; sends nothing', async () => {
    const w = mcpWorld()
    const nest = (d: number): unknown => (d === 0 ? 1 : { a: nest(d - 1) })
    const bad = [
      { t: 'x'.repeat(MCP_ARGS_CAPS.bytes - 7) },
      { a: nest(MCP_ARGS_CAPS.levels) },
      { list: Array.from({ length: MCP_ARGS_CAPS.values + 1 }, (_, k) => k) },
      { t: `a${String.fromCodePoint(0xe0041)}b` },
      { t: `a${String.fromCodePoint(0x00ad)}b` },
      { [`ticket${String.fromCodePoint(0x200d)}id`]: 1 },
      // A default-ignorable character, a control, a lone surrogate, stacked marks, a style selector in a
      // name, a long name, and long names repeated past the card's size.
      { note: `Approve${String.fromCodePoint(0xe0141)}${String.fromCodePoint(0xe0142)}` },
      { ok: 'Yes\u034f' },
      { t: 'x\u0000y' },
      { t: 'cut \ud83d' },
      { t: `e${'\u0301'.repeat(8)}` },
      { ['heart\ufe0f']: 1 },
      { ['k'.repeat(MCP_ARGS_CAPS.keyBytes + 1)]: 1 },
      chain(7),
    ]
    for (const args of bad) {
      const r = await runWriteAction(w.deps, mcpReq({ tool: 'notes_write', arguments: args }))
      expect(r, JSON.stringify(args).slice(0, 80)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.sent).toEqual([])
  })

  it('control: at the caps, with the two joiners in values, it goes out exactly as it came', async () => {
    const w = mcpWorld()
    const nest = (d: number): unknown => (d === 0 ? 'leaf' : { a: nest(d - 1) })
    const text = `می${String.fromCodePoint(0x200c)}خواهم 👩${String.fromCodePoint(0x200d)}💻`
    const cases: Record<string, unknown>[] = [
      { t: 'x'.repeat(MCP_ARGS_CAPS.bytes - 8) },
      { a: nest(MCP_ARGS_CAPS.levels - 1) },
      { list: Array.from({ length: MCP_ARGS_CAPS.values }, (_, k) => k) },
      { note: text, nested: [{ body: text }] },
      { heart: '❤️ ☺︎', ['k'.repeat(MCP_ARGS_CAPS.keyBytes)]: `e${'\u0301'.repeat(7)}\n\t` },
      chain(2),
    ]
    for (const args of cases) {
      const r = await runWriteAction(w.deps, mcpReq({ tool: 'notes_write', arguments: args }))
      expect(r, JSON.stringify(args).slice(0, 80)).toMatchObject({ ok: true })
    }
    expect(w.sent.map(s => JSON.stringify((s as { args: unknown }).args))).toEqual(cases.map(c => JSON.stringify(c)))
  })

  it('control: ordinary arguments, and names that merely contain a reserved word, go out', async () => {
    const w = mcpWorld()
    const r = await runWriteAction(w.deps, mcpReq({ tool: 'notes_write', arguments: { café: '日本語 🚀\nline 2', constructors: 1, proto: { prototypes: ['__proto__'] } } }))
    expect(r).toMatchObject({ ok: true })
    expect(w.sent).toHaveLength(1)
  })
})

describe('ReadGateway isolation', () => {
  it('ReadGateway.listTools returns reads only and callTool refuses write operations', async () => {
    const registry = buildRegistry(connectors)
    const scope: CallerScope = { kind: 'run', runId: 'r1', principalId: 'p1', requestId: 'req-1' }
    let shopifyCalls = 0
    const deps = {
      registry,
      isConfigured: () => true,
      isReady: async () => ({ ready: true as const }),
      shopifyFor: () => ({
        graphql: async () => {
          shopifyCalls++
          return ok({ data: {} })
        },
      }),
      nowMs: () => START_MS,
    }
    const listed = await listReadyTools(deps)
    const names = listed.map(t => t.name)
    expect(names).not.toContain('shopify_order_tag_add')
    expect(names).not.toContain('shopify.order.tag_add')
    expect(names).not.toContain('slack_channel_post')
    expect(names).not.toContain('slack.channel.post')

    for (const writeName of ['shopify_order_tag_add', 'shopify.order.tag_add', 'slack_channel_post', 'slack.channel.post']) {
      const r = await callReadyTool(deps, scope, writeName, {})
      expect(r).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    }
    expect(shopifyCalls).toBe(0)
  })
})

describe('Shopify write credentials & isolation', () => {
  it('parseShopifyWriteConfig ignores read app credentials and returns null when write creds are absent', () => {
    expect(
      parseShopifyWriteConfig({
        // Read app vars present, write app vars absent.
        SHOPIFY_SHOP: 'example-fixture',
        SHOPIFY_CLIENT_ID: 'test-client',
        SHOPIFY_CLIENT_SECRET: 'test-secret',
      } as Record<string, string>),
    ).toBeNull()
    expect(
      parseShopifyWriteConfig({
        SHOPIFY_WRITE_SHOP: '',
        SHOPIFY_WRITE_CLIENT_ID: '',
        SHOPIFY_WRITE_CLIENT_SECRET: '',
      }),
    ).toBeNull()
    expect(
      parseShopifyWriteConfig({
        SHOPIFY_WRITE_SHOP: SHOPIFY_WRITE_SHOP,
        SHOPIFY_WRITE_CLIENT_ID: SHOPIFY_WRITE_TEST_CLIENT_ID,
        SHOPIFY_WRITE_CLIENT_SECRET: SHOPIFY_WRITE_TEST_CLIENT_SECRET,
      }),
    ).toEqual({
      shop: SHOPIFY_WRITE_SHOP,
      clientId: SHOPIFY_WRITE_TEST_CLIENT_ID,
      clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET,
    })
  })

  it('with no write credentials, answers not_configured with sent: no and makes zero upstream calls', async () => {
    const w = shopifyWorld({ configured: false })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'not_configured' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })

  it('refuses when write app token lacks write_orders scope (sent: no, zero mutations)', async () => {
    const w = shopifyWorld()
    w.fake.scope = ['read_orders']
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'scope_mismatch' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })
})

describe('Shopify write account checks (before and during awaited steps)', () => {
  it('refuses a paused account with sent: no and zero upstream calls', async () => {
    const w = shopifyWorld({ status: async () => ok(makeAccountStatus({ paused: true })) })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })

  it('refuses a changed connectedAtMs with sent: no and zero upstream calls', async () => {
    const w = shopifyWorld({
      status: async () => ok(makeAccountStatus({ connectedAt: { iso: new Date(CONNECTED_AT_MS + 1000).toISOString(), ms: CONNECTED_AT_MS + 1000 } })),
    })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })

  it('refuses with sent: no if account becomes paused during the token grant await (zero write mutations)', async () => {
    let paused = false
    const w = shopifyWorld({
      status: async () => ok(makeAccountStatus({ paused })),
      upstreamWrap: inner => async req => {
        const res = await inner(req)
        if (new URL(req.url).pathname === '/admin/oauth/access_token') paused = true
        return res
      },
    })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
    expect(w.fake.orders.get('gid://shopify/Order/9001')!.tags).toEqual(['existing'])
  })

  // Stage 1 M2-G (from #444's review): the store the action was approved for travels as `expect.shop`, so a store change
  // with no request since is caught here, before and right before the send.
  it('refuses another store than the approved one with sent: no and zero upstream calls', async () => {
    const w = shopifyWorld({ shop: () => 'other-store' })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })

  it('refuses with sent: no if the write app\'s store changes during the token grant await (zero write mutations)', async () => {
    let shop = SHOPIFY_WRITE_SHOP
    const w = shopifyWorld({
      shop: () => shop,
      upstreamWrap: inner => async req => {
        const res = await inner(req)
        if (new URL(req.url).pathname === '/admin/oauth/access_token') shop = 'other-store'
        return res
      },
    })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })

  it('refuses with sent: no if connectedAtMs changes during the token grant await (zero write mutations)', async () => {
    let connectedAtMs = CONNECTED_AT_MS
    const w = shopifyWorld({
      status: async () => ok(makeAccountStatus({ connectedAt: { iso: new Date(connectedAtMs).toISOString(), ms: connectedAtMs } })),
      upstreamWrap: inner => async req => {
        const res = await inner(req)
        if (new URL(req.url).pathname === '/admin/oauth/access_token') connectedAtMs = CONNECTED_AT_MS + 5000
        return res
      },
    })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })
})

describe('Shopify write fault switches', () => {
  it('succeed: adds tags, returns safe ref only, logs no args or tokens', async () => {
    const w = shopifyWorld()
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(WriteResultSchema.safeParse(r).success).toBe(true)
    expect(r).toEqual({ ok: true, value: { ref: 'order 9001: priority, rush' } })
    expect(w.fake.orders.get('gid://shopify/Order/9001')!.tags).toEqual(['existing', 'priority', 'rush'])
    expect(w.fake.writes).toHaveLength(1)
    expect(logs.join('\n')).not.toMatch(/shpat_|priority|rush|9001/)
  })

  it('refuse: returns upstream_rejected with sent: no and leaves order unchanged', async () => {
    const w = shopifyWorld()
    w.fake.faults['shopify.order.tag_add'] = 'refuse'
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(WriteResultSchema.safeParse(r).success).toBe(true)
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    expect(w.fake.orders.get('gid://shopify/Order/9001')!.tags).toEqual(['existing'])
    expect(w.fake.writes).toHaveLength(1)
  })

  it('timeout: the write hangs past the deadline, answers upstream_unavailable with sent: unknown and does not retry', async () => {
    const w = shopifyWorld({ writeTimeoutMs: 50 })
    w.fake.faults['shopify.order.tag_add'] = 'timeout'
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(WriteResultSchema.safeParse(r).success).toBe(true)
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_unavailable', message: expect.stringContaining('deadline') }, sent: 'unknown' })
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.orders.get('gid://shopify/Order/9001')!.tags).toEqual(['existing'])
  })

  it('timeout: an upstream that ignores the abort signal still answers at the deadline', async () => {
    const w = shopifyWorld({
      writeTimeoutMs: 50,
      upstreamWrap: inner => async req =>
        new URL(req.url).pathname.endsWith('/graphql.json') ? new Promise<Response>(() => {}) : inner(req),
    })
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })

  it('broken_body: returns upstream_unavailable with sent: unknown', async () => {
    const w = shopifyWorld()
    w.fake.faults['shopify.order.tag_add'] = 'broken_body'
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(WriteResultSchema.safeParse(r).success).toBe(true)
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(w.fake.writes).toHaveLength(1)
  })

  it('unknown order id: returns upstream_rejected with sent: no', async () => {
    const w = shopifyWorld()
    const r = await runWriteAction(
      w.deps,
      baseShopifyReq({ args: { orderIds: ['gid://shopify/Order/999999'], tags: ['test'] } }),
    )
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
  })
})

describe('Shopify write GraphQL errors and a rejected token', () => {
  const gqlWorld = (body: unknown) =>
    shopifyWorld({
      upstreamWrap: inner => async req =>
        new URL(req.url).pathname.endsWith('/graphql.json')
          ? new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Shopify-API-Version': '2026-10' } })
          : inner(req),
    })
  const denied = [{ message: 'denied', extensions: { code: 'ACCESS_DENIED' } }]
  const throttled = [{ message: 'throttled', extensions: { code: 'THROTTLED' } }]
  const partial = { o0: { node: { id: 'gid://shopify/Order/9001' }, userErrors: [] } }

  it.each([
    ['a definite refusal with no data', { errors: denied }, 'upstream_rejected', 'no'],
    ['a definite refusal with data null', { errors: denied, data: null }, 'upstream_rejected', 'no'],
    ['a definite refusal with the order\'s root field null', { errors: denied, data: { o0: null } }, 'upstream_rejected', 'no'],
    ['a definite refusal next to an order\'s result', { errors: denied, data: partial }, 'upstream_unavailable', 'unknown'],
    ['THROTTLED with no data', { errors: throttled }, 'rate_limited', 'no'],
    ['THROTTLED with the order\'s root field null', { errors: throttled, data: { o0: null } }, 'rate_limited', 'no'],
    ['THROTTLED next to an order\'s result', { errors: throttled, data: partial }, 'rate_limited', 'unknown'],
    ['a definite refusal beside an uncoded error', { errors: [...denied, { message: 'odd' }], data: { o0: null } }, 'upstream_unavailable', 'unknown'],
    ['THROTTLED beside an uncoded error', { errors: [...throttled, { message: 'odd' }], data: { o0: null } }, 'rate_limited', 'unknown'],
    ['THROTTLED beside another code', { errors: [...throttled, ...denied], data: { o0: null } }, 'rate_limited', 'unknown'],
  ] as const)('%s answers %s, sent: %s', async (_, body, code, sent) => {
    const w = gqlWorld(body)
    const r = await runWriteAction(w.deps, baseShopifyReq())
    expect(WriteResultSchema.safeParse(r).success).toBe(true)
    expect(r).toMatchObject({ ok: false, error: { code }, sent })
  })

  it('a 401 on the write deletes the stored write token (sent: no, no retry) and the next write grants a new one', async () => {
    let rejectNext = false
    let graphqlCalls = 0
    const w = shopifyWorld({
      upstreamWrap: inner => async req => {
        if (!new URL(req.url).pathname.endsWith('/graphql.json')) return inner(req)
        graphqlCalls++
        if (rejectNext) {
          rejectNext = false
          return new Response(JSON.stringify({ errors: '[API] Invalid API key or access token' }), { status: 401 })
        }
        return inner(req)
      },
    })
    expect(await runWriteAction(w.deps, baseShopifyReq())).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(1)
    expect(w.store.get('write_record')).toBeDefined()

    rejectNext = true
    const rejected = await runWriteAction(w.deps, baseShopifyReq())
    expect(rejected).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'no' })
    expect(graphqlCalls).toBe(2)
    expect(w.store.get('write_record')).toBeUndefined()

    expect(await runWriteAction(w.deps, baseShopifyReq())).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(2)
    expect(graphqlCalls).toBe(3)
  })
})

describe('Slack outbox operation (slack.channel.post)', () => {
  /** The brand's Slack connection's own SignIn. */
  const core = (w: DeliveryWorld) => w.w.core(SLACK)

  async function slackOutboxWorld() {
    const w = deliveryWorld()
    await connectSlack(w)
    const status = must(await w.stub.slackStatus(SLACK))
    if (!status?.connectedAt) throw new Error('expected connected Slack account')
    const connectedAtMs = status.connectedAt.ms
    const stub: SlackOutboxStub = {
      slackStatus: id => w.stub.slackStatus(id),
      slackChannelInfo: (id, ch) => w.stub.slackChannelInfo(id, ch),
      slackPost: (id, req, e) => w.stub.slackPost(id, req, e),
    }
    const saidByBot: unknown[] = []
    const asBot: AsBot = async post => { saidByBot.push(post); return { ok: true, value: { ts: '1.5' } } }
    const deps: WriteGatewayDeps = {
      shopifyWrite: async () => ({ ok: false, error: { code: 'not_configured', message: 'connector not configured' }, sent: 'no' }),
      slackChannelPost: input => postSlackOutboxAction(stub, input, asBot),
      mcpToolCall: async () => { throw new Error('no MCP write here') },
    }
    return { w, stub, deps, connectedAtMs, asBot, saidByBot }
  }

  it('posts through postToSlack (escaping once, stripping links, fixed params) and returns safe ref', async () => {
    const { w, deps, connectedAtMs } = await slackOutboxWorld()
    const r = await runWriteAction(
      deps,
      baseSlackReq({
        expect: { connectedAtMs },
        args: { channelId: 'C0TEST0001', text: 'R&D check https://evil.example.com @here <@U1>' },
      }),
    )
    expect(WriteResultSchema.safeParse(r).success).toBe(true)
    expect(r).toMatchObject({ ok: true, value: { ref: expect.stringMatching(/^#ops-alerts \(\d+\.\d+\)$/) } })
    expect(w.web.violations).toEqual([])
    expect(w.web.posts).toHaveLength(1)
    expect(w.web.posts[0]!.text).toBe('*Inhouse*\nR&amp;D check [link removed] here &lt;@U1&gt;')
    expect(w.web.posts[0]!.unfurl_links).toBe('false')
    expect(w.web.posts[0]!.unfurl_media).toBe('false')
  })

  it('the morning summary keeps its lines, and a product title in it can\'t tag anyone or make a link beside the one to Today', async () => {
    const { w, deps, connectedAtMs } = await slackOutboxWorld()
    const r = await runWriteAction(deps, baseSlackReq({
      expect: { connectedAtMs },
      args: { channelId: 'C0TEST0001', title: '2 things need the team today', text: '• <!channel> Jacket <https://evil.example.com|sale> is oversold by 2\n• R&D Pack @here is sold out', link: { kind: 'today' } },
    }))
    expect(r.ok).toBe(true)
    const text = w.web.posts[0]!.text!
    expect(text).toMatch(/^\*2 things need the team today\*\n• &lt;!channel&gt; Jacket \[link removed\].*is oversold by 2\n• R&amp;D Pack here is sold out\n<https:\/\/[^|>]+\/\|Open Today>$/)
    expect(text.match(/</g)).toHaveLength(1)
    const other = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs }, args: { channelId: 'C0TEST0001', text: 'x', link: { kind: 'chat', id: 'c_1' } } }))
    expect(other).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
  })

  it("the summary's buttons go out as the bot, behind the same checks", async () => {
    const { w, deps, connectedAtMs, saidByBot } = await slackOutboxWorld()
    const bot = { text: '1 thing needs the team today', blocks: [{ type: 'divider' }] }
    const args = { channelId: 'C0TEST0001', title: '1 thing needs the team today', text: '• A', link: { kind: 'today' }, bot }
    expect(await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs }, args }))).toMatchObject({ ok: true, value: { ref: '#ops-alerts (1.5)' } })
    expect(saidByBot).toEqual([{ channelId: 'C0TEST0001', ...bot }])
    await core(w).setPaused(SLACK, true)
    expect(await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs }, args }))).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(saidByBot).toHaveLength(1)
    expect(w.web.posts).toEqual([])
  })

  it('the bot plainly refused, the connection posts the summary; an unclear answer posts nothing more', async () => {
    const { w, stub, deps, connectedAtMs } = await slackOutboxWorld()
    const args = { channelId: 'C0TEST0001', title: '1 thing needs the team today', text: '• A', link: { kind: 'today' }, bot: { text: '1 thing', blocks: [] } }
    const answering = (code: 'upstream_rejected' | 'upstream_unavailable') => runWriteAction({ ...deps, slackChannelPost: input => postSlackOutboxAction(stub, input, async () => ({ ok: false, error: hubError(code) })) }, baseSlackReq({ expect: { connectedAtMs }, args }))
    expect(await answering('upstream_unavailable')).toMatchObject({ ok: false, sent: 'unknown' })
    expect(w.web.posts).toEqual([])
    expect(await answering('upstream_rejected')).toMatchObject({ ok: true })
    expect(w.web.posts.map(m => m.text)).toEqual([expect.stringContaining('• A')])
  })

  it('refuses paused account and changed connectedAtMs with sent: no (before and during awaited channel check)', async () => {
    const { w, stub, deps, connectedAtMs, asBot } = await slackOutboxWorld()
    // Wrong connectedAtMs
    const stale = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs: connectedAtMs + 1 } }))
    expect(stale).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    expect(w.web.posts).toEqual([])

    // Paused before call
    await core(w).setPaused(SLACK, true)
    const pausedRes = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs } }))
    expect(pausedRes).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(w.web.posts).toEqual([])
    await core(w).setPaused(SLACK, false)

    // Paused DURING the awaited slackChannelInfo call
    const raceStub: SlackOutboxStub = {
      slackStatus: id => stub.slackStatus(id),
      slackChannelInfo: async (id, ch) => {
        const res = await stub.slackChannelInfo(id, ch)
        await core(w).setPaused(SLACK, true)
        return res
      },
      slackPost: (id, req, e) => stub.slackPost(id, req, e),
    }
    const raceRes = await postSlackOutboxAction(raceStub, {
      accountId: SLACK,
      expect: { connectedAtMs },
      args: { channelId: 'C0TEST0001', text: 'Should not send' },
    }, asBot)
    expect(raceRes).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(w.web.posts).toEqual([])
  })

  /** Runs `change` right after the SignIn's own `conversations.info` (the second one: the outbox's check is the first). */
  function onSignInChannelInfo(w: DeliveryWorld, change: () => Promise<void>): () => number {
    const inner: (req: Request) => Promise<Response> = w.web.fetch.bind(w.web)
    let infos = 0
    w.web.fetch = async (req: Request): Promise<Response> => {
      const res = await inner(req)
      if (new URL(req.url).pathname === '/api/conversations.info' && ++infos === 2) await change()
      return res
    }
    return () => infos
  }

  it.each([
    ['a pause', 'paused', async (w: DeliveryWorld): Promise<void> => { await core(w).setPaused(SLACK, true) }],
    ['a disconnect', 'not_configured', async (w: DeliveryWorld): Promise<void> => { await core(w).disconnect(SLACK) }],
    // The connection removed: a Slack added again is another connection (its generation starts past the tombstone).
    ['a remove', 'not_configured', async (w: DeliveryWorld): Promise<void> => { must(await removeConnection(w.w.deps(), server, { actor: firstAdmin, accountId: SLACK })) }],
  ] as const)('%s landing during the SignIn\'s own conversations.info answers %s, sent: no, nothing posted', async (_, code, change) => {
    const { w, deps, connectedAtMs } = await slackOutboxWorld()
    const infos = onSignInChannelInfo(w, () => change(w))
    const r = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs } }))
    expect(infos()).toBe(2)
    expect(r).toMatchObject({ ok: false, error: { code }, sent: 'no' })
    expect(w.web.posts).toEqual([])
  })

  it('a sign-in again during the check (the same workspace, which the connection is pinned to) keeps the approved post going', async () => {
    const { w, deps, connectedAtMs } = await slackOutboxWorld()
    onSignInChannelInfo(w, async () => { must((await signInSlack(w)).done) })
    const r = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs } }))
    expect(r).toMatchObject({ ok: true })
    expect(w.web.posts).toHaveLength(1)
  })

  it('Slack delivery (no expectation) posts exactly as before, even across a reconnect', async () => {
    const { w } = await slackOutboxWorld()
    await core(w).disconnect(SLACK)
    w.w.clock.ms += 60_000
    must((await signInSlack(w)).done)
    const r = await core(w).slackPost(SLACK, { channelId: 'C0TEST0001', title: 'T', text: 'x' })
    expect(r).toMatchObject({ ok: true })
    expect(w.web.posts).toHaveLength(1)
  })

  it('refuses a malformed expectation before any Slack call', async () => {
    const { w } = await slackOutboxWorld()
    const before = w.web.requests.length
    const r = await core(w).slackPost(SLACK, { channelId: 'C0TEST0001', title: 'T', text: 'x' }, { connectedAtMs: Number.NaN })
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(w.web.requests.length).toBe(before)
  })

  it('refuses shared, archived, private, non-member, and unknown channels with sent: no', async () => {
    const { w, deps, connectedAtMs } = await slackOutboxWorld()
    for (const [channelId, code] of [
      ['C0TEST0003', 'connect_refused'],
      ['C0TEST0004', 'connect_refused'],
      ['C0TEST0005', 'connect_refused'],
      ['C0TEST0006', 'connect_refused'],
      ['C0TEST9999', 'connect_refused'],
      ['D0TEST0001', 'invalid_args'],
    ] as const) {
      const r = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs }, args: { channelId, text: 'hi' } }))
      expect(r, channelId).toMatchObject({ ok: false, error: { code }, sent: 'no' })
    }
    expect(w.web.posts).toEqual([])
  })

  it('maps definite Slack post refusal to sent: no and lost answer (throwNextPost) to sent: unknown', async () => {
    const { w, deps, connectedAtMs } = await slackOutboxWorld()
    w.web.failNextPost = 'restricted_action'
    const refused = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs } }))
    expect(refused).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })

    w.web.throwNextPost = true
    const lost = await runWriteAction(deps, baseSlackReq({ expect: { connectedAtMs } }))
    expect(lost).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(w.web.posts).toHaveLength(1)
  })
})
