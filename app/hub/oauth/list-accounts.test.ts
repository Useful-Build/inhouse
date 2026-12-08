// listAccounts and the ConnectGateway rules (oauth/gateway.ts), moved from connectors/mcp/allowlist.test.ts "test 13" when
// the static Slack account went (open-tools T3b). Ways it can fail:
//  1. two modules on one account give two rows, or the brand's Slack connection is missing or under another connector;
//  2. a row other than Shopify's carries the write store's handle or currency, or a currency is read for a row with no store;
//  3. a currency that can't be read fails the list, or a malformed one is passed on;
//  4. a run scope reaches any ConnectGateway method, or an unreadable state reaches an object;
//  5. a Slack connection that can't be read fails the whole list (Shopify's writes and the Tools page with it).
import { describe, expect, it, vi } from 'vitest'
import type { CallerScope } from '../index/contract'
import * as G from './gateway'
import { connectors } from '../connectors/index'
import { buildRegistry, type HubConnector } from '../registry/registry'
import { firstAdmin } from '../connections/testing/kit'
import { connectSlack, must, SLACK, slackWorld, type SlackWorld } from '../connectors/slack/testing/kit'

const SERVER: CallerScope = { kind: 'server', job: 'test', requestId: 'req-accounts' }
const RUN: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-accounts' }
const MEMBER = firstAdmin.memberId
const SHOP = 'shopify:store'

/** ConnectGateway's deps over a Slack world: each object's SignIn, and the index for what is listed. */
function connectDeps(s: SlackWorld, extra: Partial<G.ConnectDeps> = {}): G.ConnectDeps {
  const { w } = s
  return {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    signIn: id => {
      const core = w.core(id)
      return {
        completeConnect: r => core.completeConnect(r),
        failConnect: r => core.failConnect(r),
        disconnect: a => core.disconnect(a),
        setPaused: (a, p) => core.setPaused(a, p),
        status: a => core.accountStatus(a),
        slackStatus: a => core.slackStatus(a),
      } satisfies G.ConnectStub
    },
    connectionListed: async id => must(await w.index().indexList()).some(e => e.accountId === id),
    listedConnections: () => w.index().indexList(),
    ...extra,
  }
}

const connected = async (): Promise<SlackWorld> => {
  const s = slackWorld()
  await connectSlack(s)
  return s
}
const shopifyOnly = (c: { id: string }) => (c.id === 'shopify' ? 'example-write' : null)

describe('listAccounts and the gateway rules', () => {
  it('one row per account id, however many modules name it: one Shopify row, and the brand\'s Slack connection under connector slack', async () => {
    const deps = connectDeps(await connected())
    expect(deps.registry.modules.filter(m => m.accountId === SHOP).length, 'the control: more than one module names the Shopify account').toBeGreaterThan(1)
    const rows = must(await G.listAccounts(deps, SERVER))
    const ids = rows.map(r => r.accountId)
    expect(new Set(ids).size).toBe(ids.length)
    expect(rows.filter(r => r.accountId === SHOP).map(r => [r.connector, r.status.kind])).toEqual([['shopify', 'client_credentials']])
    expect(rows.filter(r => r.connector === 'slack').map(r => [r.accountId, r.status.kind])).toEqual([[SLACK, 'mcp_runtime']])
  })

  it('no Slack connection: no Slack row', async () => {
    const rows = must(await G.listAccounts(connectDeps(slackWorld()), SERVER))
    expect(rows.some(r => r.connector === 'slack')).toBe(false)
  })

  it('a Slack connection that can\'t be read drops only the Slack row, logged: Shopify\'s row still answers', async () => {
    const s = await connected()
    const base = connectDeps(s)
    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)))
    try {
      const deps: G.ConnectDeps = {
        ...base,
        signIn: id => ({ ...base.signIn(id), slackStatus: async () => ({ ok: false, error: { code: 'internal', message: 'down' } }) }),
      }
      const rows = must(await G.listAccounts(deps, SERVER))
      expect(rows.some(r => r.connector === 'slack')).toBe(false)
      expect(rows.filter(r => r.accountId === SHOP).map(r => r.connector)).toEqual(['shopify'])
      expect(lines.map(l => JSON.parse(l))).toContainEqual({ event: 'hub_internal', code: 'slack_status_unread', outcome: 'internal' })
    } finally {
      spy.mockRestore()
    }
    // The control: read again, the Slack row is back.
    expect(must(await G.listAccounts(base, SERVER)).filter(r => r.connector === 'slack').map(r => r.accountId)).toEqual([SLACK])
  })

  it('the Shopify row carries the write store\'s handle when shopOf names one; no other row does', async () => {
    const s = await connected()
    const rows = must(await G.listAccounts(connectDeps(s, { shopOf: shopifyOnly }), SERVER))
    expect(rows.filter(r => 'shop' in r).map(r => [r.accountId, r.shop])).toEqual([[SHOP, 'example-write']])
    // No write store configured: no handle, so the product refuses a Shopify write (fail closed).
    const none = must(await G.listAccounts(connectDeps(s, { shopOf: () => null }), SERVER))
    expect(none.every(r => !('shop' in r))).toBe(true)
  })

  it('the Shopify row carries the write store\'s currency; asked only for a row with a store; a failed read is none', async () => {
    const s = await connected()
    const asked: string[] = []
    const rows = must(await G.listAccounts(connectDeps(s, { shopOf: shopifyOnly, currencyOf: async c => (asked.push(c.id), 'USD') }), SERVER))
    expect(rows.filter(r => 'currency' in r).map(r => [r.accountId, r.currency])).toEqual([[SHOP, 'USD']])
    expect(asked).toEqual(['shopify'])
    for (const currencyOf of [async () => null, async () => 'usd', async () => { throw new Error('down') }]) {
      const r = must(await G.listAccounts(connectDeps(s, { shopOf: shopifyOnly, currencyOf }), SERVER))
      expect(r.find(x => x.accountId === SHOP)).toMatchObject({ shop: 'example-write' })
      expect(r.some(x => 'currency' in x)).toBe(false)
    }
    // No store: never asked.
    const none = must(await G.listAccounts(connectDeps(s, { shopOf: () => null, currencyOf: async () => { throw new Error('asked') } }), SERVER))
    expect(none.every(r => !('currency' in r))).toBe(true)
  })

  it('a run scope is refused on every ConnectGateway method', async () => {
    const d = connectDeps(await connected())
    const results = [
      await G.completeConnect(d, RUN, { state: 'x.y', code: 'c', memberId: MEMBER, iss: null }),
      await G.failConnect(d, RUN, { state: 'x.y', memberId: MEMBER, error: 'access_denied', iss: null }),
      await G.disconnect(d, RUN, SLACK),
      await G.setPaused(d, RUN, SLACK, true),
      await G.listAccounts(d, RUN),
    ]
    for (const r of results) expect(r).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
  })

  it('Shopify can be paused but not disconnected from the gateway; an account no module names is unknown_tool', async () => {
    const d = connectDeps(await connected())
    const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code)
    expect(code(await G.disconnect(d, SERVER, SHOP))).toBe('invalid_args')
    expect(must(await G.setPaused(d, SERVER, SHOP, true))).toEqual({ paused: true })
    expect(must(await G.listAccounts(d, SERVER)).find(r => r.accountId === SHOP)?.status.paused).toBe(true)
    expect(must(await G.setPaused(d, SERVER, SHOP, false))).toEqual({ paused: false })
    expect(code(await G.disconnect(d, SERVER, 'nothing:here'))).toBe('unknown_tool')
    expect(code(await G.setPaused(d, SERVER, 'nothing:here', true))).toBe('unknown_tool')
  })

  it('an unreadable state prefix is state_invalid on completeConnect and accountId null on failConnect', async () => {
    const d = connectDeps(await connected())
    const done = await G.completeConnect(d, SERVER, { state: 'not-a-state', code: 'c', memberId: MEMBER, iss: null })
    expect(done.ok ? null : done.error.code).toBe('state_invalid')
    expect(await G.failConnect(d, SERVER, { state: 'not-a-state', memberId: MEMBER, error: 'access_denied', iss: null })).toEqual({ ok: true, value: { accountId: null } })
  })
})
