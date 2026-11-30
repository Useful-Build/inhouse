// Unattended reads through the Worker's own ReadGateway on workerd (Stage 1 M5-P1a, N64; the test config): the real Slack
// SignIn (connected with the fake's code, as a person would), its `conversations.info` channel check against the Web API
// fake, the MCP fake's channel reads, and M5-F's proactive fixtures (the six channels, the fixture store). "Nothing reached
// Slack" is read from the MCP fake's own call log, with a control in the same test that the log sees. Ways it can fail:
//  1. the listed fixture channel or the fixture store doesn't read unattended (the gate shut too far);
//  2. an unlisted, private or turned-private channel reads, or a search, members or profile tool lists or runs;
//  3. a missing or malformed context is read as a chat's call, at either entrypoint;
//  4. ConnectGateway.listAccounts starts taking `unattended`;
//  5. without the context, the same calls answer differently from before.
import { reset } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, ConnectGateway, HubResult, ReadGateway, ToolInfo } from './contract'
import { slackMcp } from '../testing/index'
import { mintTestCode } from '../../test/upstreams/mcp/server'
import { LOW_SKU, PROACTIVE_SHOP_HOST } from '../../test/upstreams/shopify/datasets/proactive/ids'
import { PROACTIVE_PLANTED_TEXT } from '../../test/upstreams/slack/proactive'

const run: CallerScope = { kind: 'run', runId: 'run-p1a', principalId: 'p-1', requestId: 'req-p1a' }
const server: CallerScope = { kind: 'server', job: 'poll', requestId: 'req-p1a-s' }
const gw = exports as unknown as { ReadGateway: ReadGateway; ConnectGateway: Required<ConnectGateway> }

const LISTED = ['C0PROA0001', 'C0PROA0002', 'C0PROA0004', 'C0PROA0005']
const unattended = { slackChannels: LISTED }
const SET = ['inventory_levels_get', 'order_get', 'orders_search', 'products_search', 'refunds_search', 'returns_search', 'slack_read_channel', 'slack_read_thread']

vi.setConfig({ testTimeout: 15_000 })

const fakes = async (op: unknown) => {
  const r = await gw.ConnectGateway.testFakes(server, op)
  if (!r.ok) throw new Error(`testFakes: ${r.error.code}`)
  return r.value
}
const read = (channel: string, scope: CallerScope = run) => gw.ReadGateway.callTool(scope, 'slack_read_channel', { channel_id: channel }, { unattended })
const slackCalls = () => slackMcp.toolCalls.length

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

describe('the set reads (failure 1)', () => {
  it('lists only the set, at a run scope and a server scope', async () => {
    for (const scope of [run, server]) {
      const r = (await gw.ReadGateway.listTools(scope, { unattended })) as HubResult<ToolInfo[]>
      if (!r.ok) throw new Error(r.error.code)
      expect(r.value.map(t => t.name).sort()).toEqual(SET)
    }
    // The per-call check's one name, under the context.
    expect(await gw.ReadGateway.listTools(run, { name: 'slack_search_public', unattended })).toEqual({ ok: true, value: [] })
    const one = (await gw.ReadGateway.listTools(run, { name: 'slack_read_channel', unattended })) as HubResult<ToolInfo[]>
    expect(one.ok && one.value.map(t => t.name)).toEqual(['slack_read_channel'])
  })

  it('reads a listed public channel and the fixture store', async () => {
    const before = slackCalls()
    const r = await read('C0PROA0001')
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(r)).toContain('PS-11 is moving fast this week')
    expect(slackCalls()).toBe(before + 1)
    const stock = await gw.ReadGateway.callTool(run, 'inventory_levels_get', { sku: LOW_SKU }, { unattended, testShopHost: PROACTIVE_SHOP_HOST })
    expect(stock.ok, JSON.stringify(stock)).toBe(true)
    // The planted channel reads as data (what a run does with it is triage's and the run's, not the hub's).
    expect(JSON.stringify(await read('C0PROA0005'))).toContain(PROACTIVE_PLANTED_TEXT.slice(0, 29))
  })
})

describe('refusals (failure 2)', () => {
  it('an unlisted or private channel, a search, the members, a profile and code mode are refused before Slack', async () => {
    const before = slackCalls()
    expect(await read('C0PROA0003')).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(await read('G0PROA0001')).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    for (const [name, args] of [
      ['slack_search_public', { keywords: ['restock'] }], ['slack_search_channels', { keywords: ['stock'] }], ['slack_list_user_channels', {}],
      ['slack_list_channel_members', { channel_id: 'C0PROA0001' }], ['slack_read_user_profile', {}], ['code_run', { code: 'return 1' }],
    ] as const) {
      expect(await gw.ReadGateway.callTool(run, name, args, { unattended }), name).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    }
    expect(slackCalls()).toBe(before)
    // Control: the listed channel reaches the log.
    expect((await read('C0PROA0002')).ok).toBe(true)
    expect(slackCalls()).toBe(before + 1)
  })

  it('a listed channel turned private is refused at the next read, though it is still on the list', async () => {
    expect((await read('C0PROA0004')).ok).toBe(true)
    const before = slackCalls()
    await fakes({ op: 'ext', name: 'proactive', args: { turnPrivate: true } })
    expect(await read('C0PROA0004')).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(slackCalls()).toBe(before)
  })
})

describe('the context (failures 3, 4, 5)', () => {
  it('a malformed context is refused at both entrypoints, never answered as a chat\'s', async () => {
    const before = slackCalls()
    for (const bad of [{}, { slackChannels: ['G0PROA0001'] }, { slackChannels: 'C0PROA0001' }, null]) {
      expect(await gw.ReadGateway.listTools(run, { unattended: bad } as never), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
      expect(await gw.ReadGateway.callTool(run, 'slack_search_public', { keywords: ['restock'] }, { unattended: bad } as never), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    }
    expect(slackCalls()).toBe(before)
  })

  it('listAccounts still refuses `unattended`', async () => {
    expect(await gw.ConnectGateway.listAccounts(server, { unattended })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect((await gw.ConnectGateway.listAccounts(server)).ok).toBe(true)
  })

  it('without the context, the search tools list and run, and an unlisted channel reads, as before', async () => {
    const r = (await gw.ReadGateway.listTools(run)) as HubResult<ToolInfo[]>
    expect(r.ok && r.value.map(t => t.name)).toEqual(expect.arrayContaining(['slack_search_public', 'slack_list_channel_members', 'code_run']))
    expect((await gw.ReadGateway.callTool(run, 'slack_search_public', { keywords: ['restock'] })).ok).toBe(true)
    expect((await gw.ReadGateway.callTool(run, 'slack_read_channel', { channel_id: 'C0PROA0003' })).ok).toBe(true)
  })
})
