// A proactive poll on workerd (Stage 1 M5-P1b, N59, N60; the test config): the Worker's own ReadGateway, real Dynamic
// Workers through env.LOADER, the real Shopify SignIn's counters on SQLite, the real Slack SignIn (connected with the fake's
// code) and M5-F's proactive fixtures (the fixture store, the six channels). "Nothing reached Slack" is the MCP fake's own
// call log, with a control beside it. Ways it can fail, written first:
//  1. a server-scoped poll can't read the fixtures through its allowlist, or its answer doesn't carry `failedCalls`;
//  2. a tool outside the allowlist, or `shop.graphql`, runs inside a poll;
//  3. the 151st attempt of the day runs, a replay is counted again, or the polls eat chat's room in the 300;
//  4. concurrent attempts at the real object slip past its guard;
//  5. a poll meets a warm isolate a chat's script with the same code left;
//  6. Shopify paused still runs a poll.
import { env, reset, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, CallToolOptions, ConnectGateway, HubResult, ReadGateway } from '../index/contract'
import { slackMcp } from '../testing/index'
import { readyGatewayDeps, signInName } from '../signin/signin'
import { restrictedDeps, unattendedGate } from '../registry/unattended'
import { mintTestCode } from '../../test/upstreams/mcp/server'
import { LOW_SKU, PROACTIVE_SHOP_HOST, STEP_STOCK } from '../../test/upstreams/shopify/datasets/proactive/ids'
import { DAY_CAP, DAY_CAP_MESSAGE, POLL_DAY_CAP, POLL_DAY_CAP_MESSAGE } from './caps'
import { pollJob } from './poll'
import { createCodeMode } from './run'
import { codeModeConnector, codeRun, utcDay } from './route'
import type { CounterBumpAnswer } from './types'

const run: CallerScope = { kind: 'run', runId: 'run-p1b', principalId: 'p-1', requestId: 'req-p1b' }
const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-p1b-s' }
const gw = exports as unknown as { ReadGateway: ReadGateway; ConnectGateway: Required<ConnectGateway> }
const LOADER = (env as unknown as { LOADER: WorkerLoader }).LOADER
const shopifySignIn = () => env.SIGNIN.get(env.SIGNIN.idFromName(codeModeConnector.accountId))
type Paused = { setPaused(accountId: string, paused: boolean): Promise<HubResult<{ paused: boolean }>> }

const LISTED = ['C0PROA0001', 'C0PROA0002']
const checkId = (i: number) => `wc_${String(i).padStart(22, 'W')}`
const pollScope = (check: number, attempt: string): CallerScope => ({ kind: 'server', job: pollJob(checkId(check)), requestId: attempt })
const options = (tools: string[]): CallToolOptions => ({ unattended: { slackChannels: LISTED, tools }, testShopHost: PROACTIVE_SHOP_HOST })
type PollData = { result?: unknown; error?: string; failedCalls: number; calls: number }

vi.setConfig({ testTimeout: 20_000 })

const fakes = async (op: unknown) => {
  const r = await gw.ConnectGateway.testFakes(server, op)
  if (!r.ok) throw new Error(`testFakes: ${r.error.code}`)
  return r.value
}
const poll = (code: string, tools: string[], check = 0, attempt = 'poll-1') => gw.ReadGateway.callTool(pollScope(check, attempt), 'code_run', { code }, options(tools))
const data = (r: HubResult<{ data: unknown }>): PollData => {
  if (!r.ok) throw new Error(`code_run: ${r.error.code} ${r.error.message}`)
  return r.value.data as PollData
}
const catching = (call: string) => `await (async () => { try { await ${call}; return 'reached' } catch (e) { return String(e && e.message) } })()`

beforeEach(async () => {
  await reset()
  await fakes({ op: 'reset' })
  await fakes({ op: 'ext', name: 'proactive', args: { slack: 'on' } })
  const started = await gw.ConnectGateway.startConnect(server, { accountId: 'slack:workspace', memberId: 'mem_test_0001' })
  if (!started.ok) throw new Error(`slack start: ${started.error.code}`)
  const { code, state } = await mintTestCode(started.value.authorizeUrl)
  const done = await gw.ConnectGateway.completeConnect(server, { state, code, memberId: 'mem_test_0001', actorKind: 'inhouse', iss: null })
  if (!done.ok) throw new Error(`slack complete: ${done.error.code}`)
})

const STOCK_SCRIPT = `
  const items = []
  for (const sku of ['${LOW_SKU}', 'PS-12']) {
    const r = await tools.shopify.inventory_levels_get({ sku })
    const available = r.matches.flatMap(m => m.levels).reduce((n, l) => n + l.available, 0)
    items.push({ sku, available })
  }
  const chat = await tools.slack.read_channel({ channel_id: 'C0PROA0001' })
  return { complete: true, items, slackRead: JSON.stringify(chat).includes('PS-11') }`

describe('1. a server-scoped poll reads the fixtures through its allowlist', () => {
  it('the fixture store and a listed channel; the answer carries failedCalls 0', async () => {
    const before = slackMcp.toolCalls.length
    const d = data(await poll(STOCK_SCRIPT, ['inventory_levels_get', 'slack_read_channel']))
    expect(d.error).toBeUndefined()
    const result = d.result as { complete: boolean; items: { sku: string; available: number }[]; slackRead: boolean }
    expect(result.items.find(i => i.sku === LOW_SKU)?.available).toBe(STEP_STOCK[0])
    expect(result.slackRead).toBe(true)
    expect(d).toMatchObject({ failedCalls: 0, calls: 3 })
    expect(slackMcp.toolCalls.length).toBe(before + 1)
  })
})

describe('2. only the allowlist runs inside a poll', () => {
  it('a tool outside it, a Slack search and shop.graphql are refused, counted as failed, and Slack is never asked', async () => {
    const before = slackMcp.toolCalls.length
    const d = data(await poll(`return {
      stock: ${catching(`tools.shopify.inventory_levels_get({ sku: '${LOW_SKU}' })`)},
      orders: ${catching('tools.shopify.orders_search({})')},
      search: ${catching(`tools.slack.search_public({ keywords: ['restock'] })`)},
      channel: ${catching(`tools.slack.read_channel({ channel_id: 'C0PROA0001' })`)},
      graphql: ${catching(`shop.graphql('{ shop { name } }')`)},
    }`, ['inventory_levels_get']))
    expect(d.result).toEqual({
      stock: 'reached',
      orders: expect.stringMatching(/^unattended_refused/),
      search: expect.stringMatching(/^unattended_refused/),
      channel: expect.stringMatching(/^unattended_refused/),
      graphql: expect.stringMatching(/^unattended_refused/),
    })
    expect(d.failedCalls).toBe(4)
    expect(slackMcp.toolCalls.length).toBe(before)
  })

  it('code_run under a gate for a run\'s scope, and the poll job without a gate, are refused', async () => {
    expect(await gw.ReadGateway.callTool(run, 'code_run', { code: 'return 1' }, options([]))).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(await gw.ReadGateway.callTool(pollScope(0, 'x'), 'code_run', { code: 'return 1' })).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
  })
})

describe('3. the day\'s counts', () => {
  it(`the ${POLL_DAY_CAP + 1}st attempt is refused; a replay still runs; chat keeps the rest of the 300`, async () => {
    const code = 'return { complete: true, items: [] }'
    // Four checks, so no check reaches its run cap (50 an hour) first.
    for (let i = 0; i < POLL_DAY_CAP; i++) {
      const r = await poll(code, ['inventory_levels_get'], i % 4, `poll-${i}`)
      expect(r.ok, `attempt ${i + 1}: ${JSON.stringify(r)}`).toBe(true)
    }
    const refused = await poll(code, ['inventory_levels_get'], 1, 'poll-new')
    expect(refused).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    expect(!refused.ok && refused.error.message).toContain(POLL_DAY_CAP_MESSAGE)
    // A replay of an attempt the day counted runs.
    expect((await poll(code, ['inventory_levels_get'], 0, 'poll-0')).ok).toBe(true)
    // Chat: DAY_CAP - POLL_DAY_CAP more scripts today, then the day's cap. Each run id stays under its own cap.
    for (let i = 0; i < DAY_CAP - POLL_DAY_CAP; i++) {
      const r = await gw.ReadGateway.callTool({ ...run, runId: `run-${Math.floor(i / 40)}` }, 'code_run', { code: 'return 1' })
      expect(r.ok, `chat ${i + 1}: ${JSON.stringify(r)}`).toBe(true)
    }
    const last = await gw.ReadGateway.callTool({ ...run, runId: 'run-last' }, 'code_run', { code: 'return 1' })
    expect(!last.ok && last.error.message).toContain(DAY_CAP_MESSAGE)
  }, 180_000)

  it('the real object under 160 concurrent attempts: exactly 150 counted; one attempt sent 6 times at once, counted once', async () => {
    const stub = shopifySignIn()
    const bump = async (once: string) => (await stub.bumpCounters({ once, counters: [{ key: 'pday:t', limit: POLL_DAY_CAP }, { key: 'day:t', limit: DAY_CAP }], ttlMs: 60_000 })) as HubResult<CounterBumpAnswer>
    const answers = await Promise.all(Array.from({ length: POLL_DAY_CAP + 10 }, (_, i) => bump(`pa:t:${i}`)))
    expect(answers.filter(a => a.ok && a.value.ok && !a.value.replay)).toHaveLength(POLL_DAY_CAP)
    expect(answers.filter(a => a.ok && !a.value.ok)).toHaveLength(10)
    const same = await Promise.all(Array.from({ length: 6 }, () => stub.bumpCounters({ once: 'pa:t:same', counters: [{ key: 'pday:u', limit: POLL_DAY_CAP }], ttlMs: 60_000 }))) as HubResult<CounterBumpAnswer>[]
    expect(same.filter(a => a.ok && a.value.ok && !a.value.replay)).toHaveLength(1)
    expect(same.filter(a => a.ok && a.value.ok && a.value.replay)).toHaveLength(5)
  })
})

describe('5. warm state', () => {
  it('a poll never meets the warm isolate a chat\'s script with the same code left', async () => {
    const ids: string[] = []
    const loads: string[] = []
    const spy = { get: (id: string, cb: () => WorkerLoaderWorkerCode) => (ids.push(id), LOADER.get(id, () => (loads.push(id), cb()))) } as unknown as WorkerLoader
    const codemode = createCodeMode({
      loader: spy,
      bumpCounter: async (k, l, t) => (await shopifySignIn().bumpCounter(k, l, t)) as HubResult<{ ok: boolean; count: number }>,
      bumpCounters: async req => (await shopifySignIn().bumpCounters(req)) as HubResult<CounterBumpAnswer>,
    })
    const code = `const seen = typeof globalThis.__p1b === 'string' ? globalThis.__p1b : null
      globalThis.__p1b = 'stashed by an earlier run'
      return { complete: true, items: seen ? [{ seen }] : [] }`
    const deps = await readyGatewayDeps(env)
    const gated = restrictedDeps(deps, unattendedGate({ slackChannels: [], tools: ['inventory_levels_get'] }, async () => ({ ok: false, error: { code: 'internal', message: 'unused' } })))
    const once = async (scope: CallerScope, gateway = deps) => {
      const r = await codeRun.run({ shopify: deps.shopifyFor(codeModeConnector), scope, nowMs: Date.now(), codemode, gateway }, { code })
      if (!r.ok) throw new Error(r.error.code)
      return r.value as { result: { items: unknown[] } }
    }
    await once(run)
    const chatAgain = await once(run)
    const polled = await once(pollScope(0, 'warm-1'), gated)
    // The poll's id is its own, and its first run loaded its code cold: it never saw the chat's stash.
    expect(ids[2]).not.toBe(ids[0])
    expect(ids[2]).toMatch(/^cp1-/)
    expect(loads).toContain(ids[2])
    expect(polled.result.items).toEqual([])
    // The control: when the chat's isolate stayed warm, its second run saw its own stash.
    if (loads.filter(id => id === ids[0]).length === 1) expect(chatAgain.result.items).toEqual([{ seen: 'stashed by an earlier run' }])
  })
})

describe('6. Shopify paused', () => {
  it('a poll is refused paused before anything is counted or marked; after the resume the same attempt counts, and a fresh one runs', async () => {
    const code = `const r = await tools.shopify.inventory_levels_get({ sku: '${LOW_SKU}' })
      return { complete: true, items: [{ sku: '${LOW_SKU}', n: r.matches.length }] }`
    const tools = ['inventory_levels_get']
    // A read through the test shop first: a call with testShopHost reads (and pauses) the test shop's own SignIn object.
    expect((await poll(code, tools, 0, 'warm-up')).ok).toBe(true)
    const handle = PROACTIVE_SHOP_HOST.slice(0, -'.myshopify.com'.length)
    const testShopObject = env.SIGNIN.get(env.SIGNIN.idFromName(signInName(codeModeConnector.accountId, handle))) as unknown as Paused
    // Code mode's counters live on the account's own object.
    const day = utcDay(Date.now()).key
    const kv = <T>(key: string) => runInDurableObject(shopifySignIn(), (_i, state) => state.storage.kv.get<T>(key))
    const polls = async () => (await kv<{ count: number }>(`cm:pday:${day}`))?.count ?? 0
    expect(await polls()).toBe(1)

    expect(await testShopObject.setPaused(codeModeConnector.accountId, true)).toMatchObject({ ok: true, value: { paused: true } })
    expect(await poll(code, tools, 0, 'paused-1')).toMatchObject({ ok: false, error: { code: 'paused' } })
    expect(await polls()).toBe(1)
    expect(await kv(`cm:pa:${day}:${checkId(0)}:paused-1`)).toBeUndefined()

    expect(await testShopObject.setPaused(codeModeConnector.accountId, false)).toMatchObject({ ok: true, value: { paused: false } })
    // The control: a fresh attempt runs and counts.
    expect((await poll(code, tools, 0, 'after-1')).ok).toBe(true)
    expect(await polls()).toBe(2)
    // The paused attempt was never marked: tried again now, it is counted, not read as a replay.
    expect((await poll(code, tools, 0, 'paused-1')).ok).toBe(true)
    expect(await polls()).toBe(3)
    expect(await kv(`cm:pa:${day}:${checkId(0)}:paused-1`)).toBeDefined()
  })
})
