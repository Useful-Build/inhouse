// A background run's hub reads on the test build (Stage 1 M5-P1a, N64): the egress `/hub/` route with an unattended grant and
// the hub's ReadGateway over the real service binding, through the `hubUnattended` test-fakes op (server/ops/test-fakes/
// unattended.ts), on M5-F's proactive fixtures (the six Slack channels, the fixture store). Slack is connected through the
// API as a person would. "Nothing reached Slack" is the MCP fake's own call log, with a control beside each refusal.
// Ways it can fail, written first:
//  1. the listed channel or the fixture store doesn't read for a background run;
//  2. a search, the members, a profile or code mode is listed or runs; an unlisted or private channel reads;
//  3. a channel turned private after it was listed still reads;
//  4. the egress sends a background call without the context, or asks the hub when it has none;
//  5. a malformed context reaches the hub as a chat's call.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { ensureDisconnected, fakeReset, fakeState, freshConnect, hook } from './fakes-kit.ts'
import { fixtures, testShopSet, testShopClear } from './proactive-kit.ts'

const LISTED = ['C0PROA0001', 'C0PROA0002', 'C0PROA0004', 'C0PROA0005']
const SET = ['inventory_levels_get', 'order_get', 'orders_search', 'products_search', 'refunds_search', 'returns_search', 'slack_read_channel', 'slack_read_thread']

type Answer = { code: string | null; hubAsked: boolean; sent: ({ unattended?: unknown; name?: string } | null)[]; result: { ok: boolean; value?: unknown; error?: { code: string } } | null; text: string }

async function background(request: APIRequestContext, body: Record<string, unknown>): Promise<Answer> {
  const r = await hook(request, { op: 'hubUnattended', slackChannels: LISTED, ...body })
  expect(r.status, r.text).toBe(200)
  return r.json as Answer
}
/** The hub's ReadGateway asked directly (`via: 'hub'`), with `options` as given: its HubResult. */
async function direct(request: APIRequestContext, body: Record<string, unknown>): Promise<{ ok: boolean; error?: { code: string } }> {
  const r = await hook(request, { op: 'hubUnattended', via: 'hub', ...body })
  expect(r.status, r.text).toBe(200)
  return r.json as { ok: boolean; error?: { code: string } }
}
const readChannel = (request: APIRequestContext, channel: string) => background(request, { method: 'callTool', name: 'slack_read_channel', args: { channel_id: channel } })
const slackCalls = async (request: APIRequestContext) => (await fakeState(request)).mcp.toolCalls.length

test.beforeAll(async ({ request }) => {
  await fakeReset(request)
  await freshConnect(request)
  await fixtures(request, { slack: 'on' })
  await testShopSet(request)
})
test.afterAll(async ({ request }) => {
  await testShopClear(request)
  await fakeReset(request)
  await ensureDisconnected(request)
})

test('a background run lists only the unattended set, every hub call carrying its context', async ({ request }) => {
  const a = await background(request, { method: 'listTools' })
  expect(a.code).toBe('ok')
  const value = a.result?.value as { name: string }[]
  expect(value.map(t => t.name).sort()).toEqual(SET)
  expect(a.sent).toEqual([{ unattended: { slackChannels: LISTED } }])
})

test('the listed channel and the fixture store read; the per-call check and the call both carry the context', async ({ request }) => {
  const before = await slackCalls(request)
  const a = await readChannel(request, 'C0PROA0001')
  expect(a.code, a.text).toBe('ok')
  expect(a.text).toContain('PS-11 is moving fast this week')
  expect(a.sent).toEqual([{ name: 'slack_read_channel', unattended: { slackChannels: LISTED } }, { unattended: { slackChannels: LISTED } }])
  expect(await slackCalls(request)).toBe(before + 1)
  const stock = await background(request, { method: 'callTool', name: 'inventory_levels_get', args: { sku: 'PS-11' } })
  expect(stock.code, stock.text).toBe('ok')
})

test('an unlisted or private channel and every search, members, profile and code tool are refused before Slack', async ({ request }) => {
  const before = await slackCalls(request)
  for (const channel of ['C0PROA0003', 'G0PROA0001']) {
    const a = await readChannel(request, channel)
    expect(a.result?.error?.code, channel).toBe('unattended_refused')
  }
  for (const [name, args] of [['slack_search_public', { keywords: ['restock'] }], ['slack_list_channel_members', { channel_id: 'C0PROA0001' }], ['slack_read_user_profile', {}], ['code_run', { code: 'return 1' }]] as const) {
    // The egress's per-call check: the hub doesn't list it for a background run, so the route refuses before any call.
    const a = await background(request, { method: 'callTool', name, args })
    expect(a.code, name).toBe('not_listed')
    expect(a.hubAsked, name).toBe(false)
    // And the hub itself refuses it when asked directly with the context.
    expect(await direct(request, { method: 'callTool', name, args, options: { unattended: { slackChannels: LISTED } } }), name).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
  }
  expect(await slackCalls(request)).toBe(before)
  // Control: the listed channel still reaches Slack.
  expect((await readChannel(request, 'C0PROA0002')).code).toBe('ok')
  expect(await slackCalls(request)).toBe(before + 1)
})

test('a listed channel turned private is refused at the next read', async ({ request }) => {
  expect((await readChannel(request, 'C0PROA0004')).code).toBe('ok')
  await fixtures(request, { turnPrivate: true })
  const before = await slackCalls(request)
  expect((await readChannel(request, 'C0PROA0004')).result?.error?.code).toBe('unattended_refused')
  expect(await slackCalls(request)).toBe(before)
})

test('no context: the egress refuses before the hub; a malformed one the hub refuses, never as a chat\'s call', async ({ request }) => {
  const before = await slackCalls(request)
  const none = await background(request, { method: 'callTool', name: 'slack_read_channel', args: { channel_id: 'C0PROA0001' }, slackChannels: null })
  expect(none.code).toBe('unattended_refused')
  expect(none.sent).toEqual([])
  for (const method of ['listTools', 'callTool'] as const) {
    const bad = await direct(request, { method, name: 'slack_search_public', args: { keywords: ['restock'] }, options: { unattended: { slackChannels: ['G0PROA0001'] } } })
    expect(bad, method).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
  }
  expect(await slackCalls(request)).toBe(before)
  // Control: without `unattended` at all the same search runs, as a chat's.
  expect(await direct(request, { method: 'callTool', name: 'slack_search_public', args: { keywords: ['restock'] } })).toMatchObject({ ok: true })
})
