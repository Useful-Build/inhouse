// listAccounts and the ConnectGateway rules (oauth/gateway.ts), moved from connectors/mcp/allowlist.test.ts "test 13" when
// the static Slack account went (open-tools T3b). Ways it can fail:
//  1. two modules on one account give two rows, or the brand's Slack connection is missing or under another connector;
//  2. a row other than Shopify's carries the write store's handle or currency, or a currency is read for a row with no store;
//  3. a currency that can't be read fails the list, or a malformed one is passed on;
//  4. a run scope reaches any ConnectGateway method, or an unreadable state reaches an object;
//  5. a Slack connection that can't be read fails the whole list (Shopify's writes and the Tools page with it).
import { describe, expect, it, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import type { AccountStatus, AccountSummary, CallerScope, HubResult } from '../index/contract'
import { log } from '../index/log'
import { settledAnswer } from '../../shared/rpc-answer'
import * as G from './gateway'
import { connectors } from '../connectors/index'
import { brandSlack } from '../connectors/slack/connection'
import { buildRegistry, type HubConnector, type Registry } from '../registry/registry'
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

  it('the Shopify row carries the permissions the store gave; asked only for a row with a store; a failed read is none', async () => {
    const s = await connected()
    const asked: string[] = []
    const rows = must(await G.listAccounts(connectDeps(s, { shopOf: shopifyOnly, writeScopesOf: async c => (asked.push(c.id), ['write_orders']) }), SERVER))
    expect(rows.filter(r => 'writeScopes' in r).map(r => [r.accountId, r.writeScopes])).toEqual([[SHOP, ['write_orders']]])
    expect(asked).toEqual(['shopify'])
    // A new store's first grant comes with the currency's read: the same list already carries what it gave.
    let given: string[] | null = null
    const first = must(await G.listAccounts(connectDeps(s, { shopOf: shopifyOnly, currencyOf: async () => { await Promise.resolve(); given = ['write_orders']; return 'USD' }, writeScopesOf: async () => given }), SERVER))
    expect(first.find(r => r.accountId === SHOP)).toMatchObject({ currency: 'USD', writeScopes: ['write_orders'] })
    for (const writeScopesOf of [async () => null, async () => { throw new Error('down') }]) {
      const r = must(await G.listAccounts(connectDeps(s, { shopOf: shopifyOnly, writeScopesOf }), SERVER))
      expect(r.find(x => x.accountId === SHOP)).toMatchObject({ shop: 'example-write' })
      expect(r.some(x => 'writeScopes' in x)).toBe(false)
    }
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

// Asked together (the accounts, the write store's currency and every listed connection's Slack status), the list is the
// one the asks made in a row gave. Ways it can fail:
//  6. a later account's failure, or one that answers sooner, answers instead of the first in the registry's order; the
//     rows or the Slack pick move; Slack fails the list or logs when an account failed first;
//  7. an ask waits for another's answer (the list is then one round trip per account and connection).
describe('listAccounts asks together, answers as when asked in a row', () => {
  type Outcome = 'ok' | 'err' | 'throw'
  type Slack = 'other' | 'err' | 'throw' | { active: boolean; at: number | null }
  type World = {
    accounts: { modules: number; status: Outcome; shop: boolean; currency: 'USD' | 'usd' | null | 'throw' }[]
    listed: Outcome | 'absent'
    connections: Slack[]
  }
  const world: fc.Arbitrary<World> = fc.record({
    accounts: fc.array(fc.record({
      modules: fc.integer({ min: 1, max: 2 }),
      status: fc.constantFrom<Outcome>('ok', 'ok', 'err', 'throw'),
      shop: fc.boolean(),
      currency: fc.constantFrom('USD' as const, 'usd' as const, null, 'throw' as const),
    }), { maxLength: 5 }),
    listed: fc.constantFrom<World['listed']>('ok', 'ok', 'err', 'throw', 'absent'),
    connections: fc.array(fc.oneof(
      fc.constantFrom<Slack>('other', 'err', 'throw'),
      fc.record({ active: fc.boolean(), at: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }) }),
    ), { maxLength: 6 }),
  })

  const accountOf = (i: number) => `acct:${i}`
  const connectionOf = (i: number) => `mcp:c${i}`
  const status = (accountId: string, s?: { active: boolean; at: number | null }): AccountStatus => ({
    accountId, state: s && !s.active ? 'failed' : 'active', kid: null, expiresAt: null, scopes: [], lastError: null, paused: false,
    kind: s ? 'mcp_runtime' : 'client_credentials', connectedBy: null, connectedAt: s?.at == null ? null : { ms: s.at, iso: new Date(s.at).toISOString() }, revokeFailedAt: null, needsReconnect: false,
  })
  const failed = (what: string) => ({ ok: false as const, error: { code: 'internal' as const, message: what } })
  /** An outcome as an answer: `wait` holds it until the test lets it go (a scheduler), or answers it now. */
  const answer = <T>(wait: <A>(a: Promise<A>) => Promise<A>, o: Outcome, what: string, value: T): Promise<HubResult<T>> =>
    wait(Promise.resolve(o)).then(x => {
      if (x === 'throw') throw new Error(`${what} threw`)
      return x === 'err' ? failed(what) : { ok: true as const, value }
    })

  function worldDeps(wd: World, wait: <A>(a: Promise<A>) => Promise<A>): G.ConnectDeps {
    const modules = wd.accounts.flatMap((a, i) => Array.from({ length: a.modules }, (_, k) => ({ id: `mod${i}.${k}`, accountId: accountOf(i) })))
    const byAccount = (id: string) => wd.accounts[Number(id.slice('acct:'.length))]!
    const byConnection = (id: string) => wd.connections[Number(id.slice('mcp:c'.length))]!
    return {
      registry: { modules } as unknown as Registry,
      isConfigured: m => m.id.endsWith('.0'),
      signIn: () => ({
        status: a => answer(wait, byAccount(a).status, a, status(a)),
        slackStatus: a => {
          const c = byConnection(a)
          return typeof c === 'object' ? answer(wait, 'ok', a, status(a, c)) : answer(wait, c === 'other' ? 'ok' : c, a, null)
        },
      }) as Partial<G.ConnectStub> as G.ConnectStub,
      shopOf: m => (byAccount(m.accountId).shop ? `shop-${m.accountId}` : null),
      currencyOf: async m => {
        const c = await wait(Promise.resolve(byAccount(m.accountId).currency))
        if (c === 'throw') throw new Error('currency threw')
        return c
      },
      ...(wd.listed === 'absent' ? {} : { listedConnections: () => answer(wait, wd.listed as Outcome, 'index', wd.connections.map((_, i) => ({ accountId: connectionOf(i) }))) }),
    }
  }

  /** listAccounts and findBrandSlack as they were, asking in a row: the reference. */
  async function listAccountsInRow(deps: G.ConnectDeps): Promise<HubResult<AccountSummary[]>> {
    const first = new Map<string, HubConnector>()
    for (const m of deps.registry.modules) if (!first.has(m.accountId)) first.set(m.accountId, m)
    const rows: AccountSummary[] = []
    for (const [accountId, m] of first) {
      const status = await settledAnswer(deps.signIn(accountId).status(accountId))
      if (!status.ok) return status
      const configured = deps.registry.modules.filter(x => x.accountId === accountId).some(x => deps.isConfigured(x))
      const shop = deps.shopOf?.(m) ?? null
      let currency: string | null = null
      if (shop !== null && deps.currencyOf) {
        try {
          const c = await deps.currencyOf(m)
          currency = typeof c === 'string' && /^[A-Z]{3}$/.test(c) ? c : null
        } catch {
          currency = null
        }
      }
      rows.push({ accountId, connector: m.id, configured, status: status.value, ...(shop !== null ? { shop } : {}), ...(currency !== null ? { currency } : {}) })
    }
    if (deps.listedConnections) {
      const slack = await (async () => {
        const ids = await deps.listedConnections!()
        if (!ids.ok) return ids
        const found: { accountId: string; status: AccountStatus }[] = []
        for (const { accountId } of ids.value) {
          const s = await settledAnswer(deps.signIn(accountId).slackStatus(accountId))
          if (!s.ok) return s
          if (s.value !== null) found.push({ accountId, status: s.value })
        }
        return { ok: true as const, value: brandSlack(found) }
      })()
      if (!slack.ok) log('hub_internal', { code: 'slack_status_unread', outcome: slack.error.code })
      else if (slack.value !== null) rows.push({ accountId: slack.value.accountId, connector: 'slack', configured: true, status: slack.value.status })
    }
    return { ok: true, value: rows }
  }

  /** The answer or the throw's message, and the Slack lines logged. */
  async function outcome(run: Promise<HubResult<AccountSummary[]>>, settle: () => Promise<unknown>) {
    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)))
    try {
      const done = run.then(value => ({ value }), (e: Error) => ({ threw: e.message }))
      await settle()
      return { ...(await done), slackLines: lines.filter(l => l.includes('slack_status_unread')) }
    } finally {
      spy.mockRestore()
    }
  }

  test.prop([world, fc.scheduler()], { numRuns: 300 })('for any answers in any order: the rows, the first failure in the old order, the Slack pick and its log', async (wd, s) => {
    const inRow = await outcome(listAccountsInRow(worldDeps(wd, a => a)), async () => {})
    // Let go one held answer at a time, the scheduler's pick, until nothing is held once every hop has run.
    const settle = async () => {
      for (;;) {
        await new Promise(resolve => setImmediate(resolve))
        if (s.count() === 0) return
        await s.waitOne()
      }
    }
    const together = await outcome(G.listAccounts(worldDeps(wd, a => s.schedule(a)), SERVER), settle)
    expect(together).toEqual(inRow)
  })

  it('every account, the currency and every listed connection\'s Slack status are asked before any of them answers', async () => {
    const started: string[] = []
    const held: (() => void)[] = []
    /** Started now, answered only when the test lets go. */
    const hold = <T>(what: string, value: T) => {
      started.push(what)
      return new Promise<T>(resolve => void held.push(() => resolve(value)))
    }
    const listed = Array.from({ length: 4 }, (_, i) => ({ accountId: connectionOf(i) }))
    let releaseList!: () => void
    const deps: G.ConnectDeps = {
      registry: { modules: [0, 1, 2].map(i => ({ id: `mod${i}`, accountId: accountOf(i) })) } as unknown as Registry,
      isConfigured: () => true,
      signIn: () => ({
        status: a => hold(`status ${a}`, { ok: true as const, value: status(a) }),
        slackStatus: a => hold(`slack ${a}`, { ok: true as const, value: a === connectionOf(2) ? status(a, { active: true, at: 1 }) : null }),
      }) as Partial<G.ConnectStub> as G.ConnectStub,
      shopOf: m => (m.accountId === accountOf(1) ? 'store' : null),
      currencyOf: () => hold('currency', 'USD'),
      // The index answers first: Slack statuses can only be asked once it has named the connections.
      listedConnections: () => new Promise(resolve => void (releaseList = () => resolve({ ok: true, value: listed }))),
    }
    const flush = () => new Promise(resolve => setImmediate(resolve))
    const list = G.listAccounts(deps, SERVER)
    await flush()
    releaseList()
    await flush()
    expect(started.sort()).toEqual(['currency', ...[0, 1, 2].map(i => `status ${accountOf(i)}`), ...listed.map(c => `slack ${c.accountId}`)].sort())
    for (const go of held) go()
    const rows = must(await list)
    expect(rows.map(r => [r.accountId, r.connector, r.currency ?? null])).toEqual([[accountOf(0), 'mod0', null], [accountOf(1), 'mod1', 'USD'], [accountOf(2), 'mod2', null], [connectionOf(2), 'slack', null]])
  })
})
