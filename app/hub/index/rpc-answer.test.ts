// Every ConnectGateway, DeliveryGateway and WriteGateway path answers plain data and releases the SignIn object's
// answer. Workers RPC gives each object an RPC returns a disposer
// (https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/, read 2026-11-26), and a method that returns
// such an answer as is keeps its call open until the caller disposes it: a gateway that passed a SignIn answer on kept
// the product's call open, and BrandAgent then never went idle. Ways it can fail:
//  1. a method returns the SignIn answer itself (it still carries the disposer);
//  2. a method builds its own answer but never releases the SignIn's;
//  3. the copy changes what the method answered.
// The stubs here hand answers over as Workers RPC does: the data plus a counted disposer.
import { describe, expect, it } from 'vitest'
import type { CallerScope } from './contract'
import * as G from '../oauth/gateway'
import { connectors } from '../connectors/index'
import { buildRegistry, type HubConnector } from '../registry/registry'
import { firstAdmin } from '../connections/testing/kit'
import { checkChannel, listChannels, postNotice, type DeliveryDeps } from '../connectors/slack/gateway'
import { postSlackOutboxAction } from '../connectors/slack/outbox'
import { connectSlack, deliveryStub, deliveryWorld, must, SLACK, slackWorld, type SlackWorld } from '../connectors/slack/testing/kit'
import { shopifyWriteVia } from '../outbox-entry/gateway'

const SERVER: CallerScope = { kind: 'server', job: 'test', requestId: 'req-rpc' }
const MEMBER = firstAdmin.memberId
const DISPOSE = (Symbol as unknown as { dispose: symbol }).dispose

type Ledger = { handed: number; released: number }

/** The stub with each method's answer handed over as Workers RPC does: with a disposer, counted in `ledger`. */
function overRpc<T extends object>(stub: T, ledger: Ledger): T {
  return new Proxy(stub, {
    get(target, key) {
      const v = Reflect.get(target, key) as unknown
      if (typeof v !== 'function') return v
      return async (...args: unknown[]) => {
        const answer = (await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args)) as object
        ledger.handed++
        let done = false
        return Object.assign({}, answer, { [DISPOSE]: () => { if (!done) { done = true; ledger.released++ } } })
      }
    },
  })
}

/** No disposer anywhere in the answer, and every SignIn answer it read was released. */
function expectPlain(r: unknown, ledger: Ledger): void {
  const seen: unknown[] = [r]
  while (seen.length > 0) {
    const v = seen.pop()
    if (typeof v !== 'object' || v === null) continue
    expect(Object.getOwnPropertySymbols(v)).toEqual([])
    seen.push(...Object.values(v))
  }
  expect(ledger.handed).toBeGreaterThan(0)
  expect(ledger.released).toBe(ledger.handed)
}

/** ConnectGateway's deps over a Slack world: each object's SignIn, and the index for what is listed. */
function connectDeps(s: SlackWorld): G.ConnectDeps {
  const { w } = s
  const listed = async () => must(await w.index().indexList()).map(e => e.accountId)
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
    connectionListed: async id => (await listed()).includes(id),
    listedConnections: () => w.index().indexList(),
  }
}

describe('ConnectGateway answers plain data and releases every SignIn answer', () => {
  /** Slack added and signed in once, so its object holds a record. */
  const setup = async () => {
    const s = slackWorld()
    await connectSlack(s)
    const ledger: Ledger = { handed: 0, released: 0 }
    const base = connectDeps(s)
    const d: G.ConnectDeps = { ...base, signIn: id => overRpc(base.signIn(id), ledger) }
    return { s, d, ledger }
  }
  /** A sign-in started now: its state. */
  const stateOf = async (s: SlackWorld) => {
    const started = must(await s.w.deps().hooks.startConnectionSignIn({ deps: s.w.deps() }, { actor: firstAdmin, accountId: SLACK }))
    return new URL(started.authorizeUrl).searchParams.get('state')!
  }

  it('completeConnect (the SignIn answer, passed on before the fix)', async () => {
    const { s, d, ledger } = await setup()
    const r = await G.completeConnect(d, SERVER, { state: await stateOf(s), code: 'not-a-real-code', memberId: MEMBER, iss: null })
    expect(r.ok).toBe(false)
    expectPlain(r, ledger)
  })

  it('failConnect (the SignIn answer, passed on before the fix)', async () => {
    const { s, d, ledger } = await setup()
    const r = await G.failConnect(d, SERVER, { state: await stateOf(s), memberId: MEMBER, error: 'access_denied', iss: null })
    expect(r).toEqual({ ok: true, value: { accountId: SLACK } })
    expectPlain(r, ledger)
  })

  it('disconnect', async () => {
    const { d, ledger } = await setup()
    const r = await G.disconnect(d, SERVER, SLACK)
    expectPlain(r, ledger)
  })

  it('setPaused (the SignIn answer, passed on before the fix)', async () => {
    const { d, ledger } = await setup()
    const r = await G.setPaused(d, SERVER, SLACK, true)
    expect(r).toEqual({ ok: true, value: { paused: true } })
    expectPlain(r, ledger)
  })

  it('listAccounts, read whole and when a status read fails (passed on before the fix)', async () => {
    const { d, ledger } = await setup()
    const rows = await G.listAccounts(d, SERVER)
    // Shopify's account, and the brand's Slack connection's row.
    expect(rows.ok && rows.value.map(r => [r.accountId, r.connector])).toEqual([['shopify:store', 'shopify'], [SLACK, 'slack']])
    expectPlain(rows, ledger)

    const failing: Ledger = { handed: 0, released: 0 }
    const down = { ok: false, error: { code: 'internal', message: 'internal error' } } as const
    const broken: G.ConnectDeps = { ...d, signIn: id => overRpc({ ...d.signIn(id), status: async () => down }, failing) }
    const r = await G.listAccounts(broken, SERVER)
    expect(r).toEqual(down)
    expectPlain(r, failing)

    // The Slack row's own read failing drops only that row (oauth/list-accounts.test.ts): the rest is still plain, and
    // every SignIn answer read, the failed one included, released.
    const slackDown: Ledger = { handed: 0, released: 0 }
    const brokenSlack: G.ConnectDeps = { ...d, signIn: id => overRpc({ ...d.signIn(id), slackStatus: async () => down }, slackDown) }
    const r2 = await G.listAccounts(brokenSlack, SERVER)
    expect(r2.ok && r2.value.map(r => [r.accountId, r.connector])).toEqual([['shopify:store', 'shopify']])
    expectPlain(r2, slackDown)
  })
})

describe('DeliveryGateway answers plain data and releases every SignIn answer', () => {
  const setup = async () => {
    const w = deliveryWorld()
    await connectSlack(w)
    const ledger: Ledger = { handed: 0, released: 0 }
    const d: DeliveryDeps = { listed: w.deps.listed, signIn: id => overRpc(deliveryStub(w.w, id), ledger) }
    return { d, ledger }
  }

  it('postNotice (the SignIn answer, passed on before the fix)', async () => {
    const { d, ledger } = await setup()
    const r = await postNotice(d, SERVER, { noticeId: 'n_AAAAAAAAAAAAAAAAAAAAAA', channelId: 'C0TEST0001', title: 'T', text: 'x' })
    expect(r.ok).toBe(true)
    expectPlain(r, ledger)
  })

  it('listChannels (the SignIn answer, passed on before the fix)', async () => {
    const { d, ledger } = await setup()
    const r = await listChannels(d, SERVER, {})
    expect(r.ok).toBe(true)
    expectPlain(r, ledger)
  })

  it('checkChannel (the SignIn answer, passed on before the fix)', async () => {
    const { d, ledger } = await setup()
    const r = await checkChannel(d, SERVER, { channelId: 'C0TEST0003' })
    expect(r).toEqual({ ok: true, value: { id: 'C0TEST0003', name: 'partner-shared', isMember: true, shared: true, archived: false, private: false } })
    expectPlain(r, ledger)
  })
})

describe('WriteGateway answers plain data and releases every SignIn answer', () => {
  it('the Slack outbox post: status, channel check, status again and the post, each released', async () => {
    const w = deliveryWorld()
    await connectSlack(w)
    const status = must(await w.stub.slackStatus(SLACK))
    if (!status?.connectedAt) throw new Error('expected a connected Slack account')
    const ledger: Ledger = { handed: 0, released: 0 }
    const stub = overRpc({
      slackStatus: (id: string) => w.stub.slackStatus(id),
      slackChannelInfo: (id: string, ch: string) => w.stub.slackChannelInfo(id, ch),
      slackPost: w.stub.slackPost,
    }, ledger)
    const r = await postSlackOutboxAction(stub, { accountId: SLACK, expect: { connectedAtMs: status.connectedAt.ms }, args: { channelId: 'C0TEST0001', text: 'x' } }, async () => { throw new Error('not the bot’s') })
    expect(r).toMatchObject({ ok: true, value: { ref: expect.stringMatching(/^#ops-alerts \(\d+\.\d+\)$/) } })
    expect(ledger.handed).toBe(4)
    expectPlain(r, ledger)
  })

  it('the Slack outbox post refused at the channel check (its error read from the SignIn answer)', async () => {
    const w = deliveryWorld()
    await connectSlack(w)
    const status = must(await w.stub.slackStatus(SLACK))
    if (!status?.connectedAt) throw new Error('expected a connected Slack account')
    const ledger: Ledger = { handed: 0, released: 0 }
    const stub = overRpc({
      slackStatus: (id: string) => w.stub.slackStatus(id),
      slackChannelInfo: async () => ({ ok: false as const, error: { code: 'upstream_rejected' as const, message: 'no' } }),
      slackPost: w.stub.slackPost,
    }, ledger)
    const r = await postSlackOutboxAction(stub, { accountId: SLACK, expect: { connectedAtMs: status.connectedAt.ms }, args: { channelId: 'C0TEST0001', text: 'x' } }, async () => { throw new Error('not the bot’s') })
    expect(r).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'no' }, sent: 'no' })
    expectPlain(r, ledger)
  })

  it("the test build's Shopify tag add (the SignIn answer, passed on before the fix)", async () => {
    const ledger: Ledger = { handed: 0, released: 0 }
    const stub = overRpc({ runWrite: async () => ({ ok: true as const, value: { ref: 'order 9001' } }) }, ledger)
    const r = await shopifyWriteVia(stub, { operation: 'shopify.order.tag_add', accountId: 'shopify:store', expect: { connectedAtMs: 1 }, args: {} })
    expect(r).toEqual({ ok: true, value: { ref: 'order 9001' } })
    expectPlain(r, ledger)
  })
})
